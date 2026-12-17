import fs from 'node:fs/promises';
import path from 'node:path';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';
import {
  evaluateMultiConfluenceSignal,
  type StrategyEvaluationResult,
  type EntryTimeframe,
  type SignalDirection,
  type PillarBreakdown
} from '../src/engine/acsbStrategyEngine';
import {
  ResilientExchangeClient,
  DEFAULT_LIQUID_PERP_SYMBOLS
} from './exchangeClient';

const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';
const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'forward-test-state.json');
const PAPER_NOTIONAL_USD = 100;

export type ForwardTradeStatus = 'ACTIVE' | 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT';

export interface ForwardTestTrade {
  id: string;
  symbol: string;
  pair: string;
  direction: SignalDirection;
  timeframe: EntryTimeframe;
  confluenceScore: number;
  pillars: PillarBreakdown;
  alignedIndicators: string[];
  reasoning: string;
  entryPrice: number;
  entryLow: number;
  entryHigh: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  rrRatio: number;
  rrTp3Ratio: number;
  status: ForwardTradeStatus;
  tp1Hit: boolean;
  tp1HitAt: number | null;
  tp2Hit: boolean;
  tp2HitAt: number | null;
  tp3Hit: boolean;
  tp3HitAt: number | null;
  slHit: boolean;
  slHitAt: number | null;
  highestPrice: number;
  lowestPrice: number;
  lastPrice: number;
  feePct: number;
  grossPnlPct: number;
  netPnlPct: number;
  netPnlUsd: number;
  openedAt: number;
  closedAt: number | null;
  updatedAt: number;
}

export interface ScannerConfigState {
  symbols: string[];
  entryTimeframe: EntryTimeframe;
  scanIntervalMs: number;
  priceMonitorIntervalMs: number;
  coinCooldownMs: number;
  maxActiveSignals: number;
  minConfluenceScore: number;
  minRiskReward: number;
  minAdx: number;
  heartbeatIntervalMs: number;
  roundTripFeePct: number;
}

export interface CoinScanVerdict {
  symbol: string;
  pair: string;
  livePrice: number;
  timeframe: EntryTimeframe;
  htfBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  htf1hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  direction: SignalDirection | null;
  confluenceScore: number;
  adx14: number;
  rsi14: number;
  volumeRatio: number;
  rrRatio: number;
  smcStructure: string;
  passed: boolean;
  cooldownRemainingMs: number;
  statusLabel: string;
  blockReasons: string[];
  evaluatedAt: number;
}

export interface IndicatorPerformanceRow {
  indicator: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgNetPnlPct: number;
  profitFactor: number;
  totalNetPnlUsd: number;
}

export interface StrategyPillarPerformanceRow {
  pillar: string;
  avgScore: number;
  winRatePct: number;
  trades: number;
}

export interface ForwardTestPersistedState {
  activeTrades: ForwardTestTrade[];
  closedTrades: ForwardTestTrade[];
  cooldowns: Record<string, number>; // symbol -> expiresAtMs
  latestVerdicts: Record<string, CoinScanVerdict>;
  stats: {
    startedAt: number;
    scanCycles: number;
    totalPairsScanned: number;
    totalSignalsGenerated: number;
    errorCount: number;
    lastScanAt: number | null;
    lastScanDurationMs: number | null;
    lastHeartbeatAt: number | null;
    lastErrorMessage: string | null;
    lastErrorAt: number | null;
  };
  updatedAt: number;
}

function formatPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0.00';
  if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(3);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function pctMove(direction: SignalDirection, entry: number, exitPrice: number): number {
  if (entry <= 0 || exitPrice <= 0) return 0;
  return direction === 'LONG' ? ((exitPrice - entry) / entry) * 100 : ((entry - exitPrice) / entry) * 100;
}

function computeForwardTradeGrossPct(trade: ForwardTestTrade, currentPrice: number): number {
  // Forward-Test staged exit accounting: TP1 (33%), TP2 (33%), TP3 (34%)
  let realized = 0;
  let remainingWeight = 1.0;

  if (trade.tp1Hit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.tp1) * 0.33;
    remainingWeight -= 0.33;
  }
  if (trade.tp2Hit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.tp2) * 0.33;
    remainingWeight -= 0.33;
  }
  if (trade.tp3Hit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.tp3) * 0.34;
    remainingWeight = 0;
  } else if (trade.slHit) {
    realized += pctMove(trade.direction, trade.entryPrice, trade.stopLoss) * remainingWeight;
    remainingWeight = 0;
  } else if (remainingWeight > 0 && currentPrice > 0) {
    realized += pctMove(trade.direction, trade.entryPrice, currentPrice) * remainingWeight;
  }

  return Number(realized.toFixed(4));
}

export class AcsbScannerService {
  private readonly exchange = new ResilientExchangeClient();
  private db: Firestore | null = null;
  private config: ScannerConfigState;
  private state: ForwardTestPersistedState;
  private running = false;
  private scanInFlight = false;
  private priceMonitorInFlight = false;
  private scanTimer: NodeJS.Timeout | null = null;
  private priceTimer: NodeJS.Timeout | null = null;
  private startedAtMs = Date.now();
  private lastAdminAlertByKey = new Map<string, number>();
  private initialized = false;

  constructor() {
    const rawSymbols = (process.env.SCAN_SYMBOLS || '').trim();
    const symbols = rawSymbols
      ? rawSymbols.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
      : [...DEFAULT_LIQUID_PERP_SYMBOLS];

    const tfRaw = (process.env.ENTRY_TIMEFRAME || '15m').trim();
    const entryTimeframe: EntryTimeframe = tfRaw === '5m' ? '5m' : '15m';

    this.config = {
      symbols,
      entryTimeframe,
      scanIntervalMs: Math.max(15_000, Number(process.env.SCAN_INTERVAL_MS || 60_000)),
      priceMonitorIntervalMs: Math.max(5_000, Number(process.env.PRICE_MONITOR_INTERVAL_MS || 15_000)),
      coinCooldownMs: Math.max(60_000, Number(process.env.COIN_COOLDOWN_HOURS || 4) * 3_600_000),
      maxActiveSignals: Math.max(1, Math.min(20, Number(process.env.MAX_ACTIVE_SIGNALS || 5))),
      minConfluenceScore: Math.max(50, Math.min(99, Number(process.env.MIN_CONFLUENCE_SCORE || 75))),
      minRiskReward: Math.max(1.2, Math.min(6.0, Number(process.env.MIN_RISK_REWARD || 2.0))),
      minAdx: 20,
      heartbeatIntervalMs: Math.max(300_000, Number(process.env.HEARTBEAT_INTERVAL_HOURS || 6) * 3_600_000),
      roundTripFeePct: Math.max(0, Math.min(1, Number(process.env.ROUND_TRIP_FEE_PCT || 0.1)))
    };

    this.state = this.createEmptyState();
    this.initFirebaseAdmin();
  }

  private createEmptyState(): ForwardTestPersistedState {
    return {
      activeTrades: [],
      closedTrades: [],
      cooldowns: {},
      latestVerdicts: {},
      stats: {
        startedAt: this.startedAtMs,
        scanCycles: 0,
        totalPairsScanned: 0,
        totalSignalsGenerated: 0,
        errorCount: 0,
        lastScanAt: null,
        lastScanDurationMs: null,
        lastHeartbeatAt: null,
        lastErrorMessage: null,
        lastErrorAt: null
      },
      updatedAt: Date.now()
    };
  }

  private initFirebaseAdmin(): void {
    try {
      const saJson = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      if (!saJson && getApps().length === 0) {
        return;
      }
      let app;
      if (getApps().length > 0) {
        app = getApp();
      } else {
        const parsed = JSON.parse(saJson);
        if (typeof parsed.private_key === 'string' && !parsed.private_key.includes('\n')) {
          parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
        }
        app = initializeApp({
          credential: cert(parsed),
          projectId: parsed.project_id || FIREBASE_PROJECT_ID
        });
      }
      this.db = getFirestore(app);
      console.log('[ScannerService] Firestore connected for Forward-Test persistence.');
    } catch (err: any) {
      console.warn('[ScannerService] Firestore unavailable, using local JSON fallback:', err?.message || err);
      this.db = null;
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.loadState();
  }

  private async loadState(): Promise<void> {
    let loaded: Partial<ForwardTestPersistedState> | null = null;

    if (this.db) {
      try {
        const snap = await this.db.collection('acsb_forward_test').doc('state').get();
        if (snap.exists) {
          loaded = snap.data() as Partial<ForwardTestPersistedState>;
        }
      } catch (err: any) {
        console.warn('[ScannerService] Firestore load warning:', err?.message || err);
      }
    }

    if (!loaded) {
      try {
        const raw = await fs.readFile(STATE_FILE_PATH, 'utf8');
        loaded = JSON.parse(raw) as Partial<ForwardTestPersistedState>;
      } catch {
        loaded = null;
      }
    }

    if (loaded) {
      const base = this.createEmptyState();
      this.state = {
        activeTrades: Array.isArray(loaded.activeTrades) ? loaded.activeTrades : [],
        closedTrades: Array.isArray(loaded.closedTrades) ? loaded.closedTrades : [],
        cooldowns: loaded.cooldowns && typeof loaded.cooldowns === 'object' ? loaded.cooldowns : {},
        latestVerdicts: loaded.latestVerdicts && typeof loaded.latestVerdicts === 'object' ? loaded.latestVerdicts : {},
        stats: {
          ...base.stats,
          ...(loaded.stats || {}),
          startedAt: this.startedAtMs
        },
        updatedAt: loaded.updatedAt || Date.now()
      };
    }
  }

  private async saveState(): Promise<void> {
    this.state.updatedAt = Date.now();
    try {
      await fs.mkdir(path.dirname(STATE_FILE_PATH), { recursive: true });
      await fs.writeFile(STATE_FILE_PATH, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err: any) {
      console.warn('[ScannerService] Local state write failed:', err?.message || err);
    }

    if (this.db) {
      try {
        await this.db
          .collection('acsb_forward_test')
          .doc('state')
          .set(
            {
              ...this.state,
              syncedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
      } catch (err: any) {
        console.warn('[ScannerService] Firestore save warning:', err?.message || err);
      }
    }
  }

  private async sendTelegram(html: string, options?: { adminOnly?: boolean; silent?: boolean }): Promise<boolean> {
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const defaultChatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    const adminChatId = (process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim() || defaultChatId;
    const chatId = options?.adminOnly ? adminChatId : defaultChatId;

    if (!token || !chatId) return false;
    try {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: html,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          disable_notification: Boolean(options?.silent)
        })
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[ScannerService] Telegram dispatch error HTTP ${res.status}: ${text.slice(0, 180)}`);
        return false;
      }
      return true;
    } catch (err: any) {
      console.warn('[ScannerService] Telegram network error:', err?.message || err);
      return false;
    }
  }

  private async notifyAdminError(key: string, message: string): Promise<void> {
    const now = Date.now();
    this.state.stats.errorCount += 1;
    this.state.stats.lastErrorMessage = message;
    this.state.stats.lastErrorAt = now;

    const lastSent = this.lastAdminAlertByKey.get(key) || 0;
    if (now - lastSent < 5 * 60_000) return;
    this.lastAdminAlertByKey.set(key, now);

    const html = [
      `🚨 <b>ACSB Scanner Critical Alert</b>`,
      `<b>Component:</b> <code>${escapeHtml(key)}</code>`,
      `<b>Error:</b> <code>${escapeHtml(message.slice(0, 350))}</code>`,
      `<b>Uptime:</b> ${formatDuration(now - this.startedAtMs)} • <b>Total Errors:</b> ${this.state.stats.errorCount}`
    ].join('\n');

    await this.sendTelegram(html, { adminOnly: true, silent: false });
  }

  private async emitTelegramSignal(trade: ForwardTestTrade): Promise<void> {
    const emoji = trade.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
    const reasonsList = trade.alignedIndicators.map((ind) => `• ${escapeHtml(ind)}`).join('\n');
    const html = [
      `🤖 <b>AMTOLA CRYPTO SIGNALS BOT (ACSB)</b>`,
      `📌 <i>Forward-Test Signal (Multi-Confluence Engine)</i>`,
      ``,
      `🪙 <b>Pair:</b> #${escapeHtml(trade.pair)}`,
      `📈 <b>Direction:</b> <b>${emoji}</b>`,
      `⏱ <b>Timeframe:</b> ${trade.timeframe} (1H + 4H HTF Aligned)`,
      `🧠 <b>Confluence Score:</b> <b>${trade.confluenceScore}/100</b>`,
      ``,
      `🎯 <b>Entry Zone:</b> <code>$${formatPrice(trade.entryLow)} – $${formatPrice(trade.entryHigh)}</code>`,
      `🛑 <b>Stop Loss:</b> <code>$${formatPrice(trade.stopLoss)}</code>`,
      `✅ <b>TP1 (1.25R):</b> <code>$${formatPrice(trade.tp1)}</code>`,
      `🚀 <b>TP2 (2.05R):</b> <code>$${formatPrice(trade.tp2)}</code>`,
      `💎 <b>TP3 (3.20R):</b> <code>$${formatPrice(trade.tp3)}</code>`,
      `⚖️ <b>Risk / Reward:</b> <code>1:${trade.rrRatio.toFixed(2)}</code> (TP3: <code>1:${trade.rrTp3Ratio.toFixed(2)}</code>)`,
      ``,
      `<b>Key Aligned Indicators:</b>`,
      reasonsList || `• ${escapeHtml(trade.reasoning)}`
    ].join('\n');

    await this.sendTelegram(html, { adminOnly: false, silent: false });
  }

  private async emitTelegramTradeUpdate(trade: ForwardTestTrade, event: 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT'): Promise<void> {
    const icon = event === 'SL_HIT' ? '🛑' : '✅';
    const netSign = trade.netPnlPct >= 0 ? '+' : '';
    const html = [
      `${icon} <b>ACSB Forward-Test Update · #${escapeHtml(trade.pair)}</b>`,
      `<b>Status:</b> <b>${event}</b> (${trade.direction} · ${trade.timeframe})`,
      `<b>Entry:</b> <code>$${formatPrice(trade.entryPrice)}</code> • <b>Last:</b> <code>$${formatPrice(trade.lastPrice)}</code>`,
      `<b>Net PnL (after ${trade.feePct.toFixed(2)}% fee):</b> <code>${netSign}${trade.netPnlPct.toFixed(2)}%</code> (<code>${netSign}$${trade.netPnlUsd.toFixed(2)}</code>)`,
      `<b>Duration:</b> ${formatDuration((trade.closedAt || Date.now()) - trade.openedAt)}`
    ].join('\n');

    await this.sendTelegram(html, { adminOnly: false, silent: false });
  }

  private async maybeSendHeartbeat(force = false): Promise<void> {
    const now = Date.now();
    const last = this.state.stats.lastHeartbeatAt || 0;
    if (!force && last > 0 && now - last < this.config.heartbeatIntervalMs) {
      return;
    }

    const perf = this.getPerformanceSummary();
    const activeCooldownCount = this.pruneAndCountCooldowns(now);

    const html = [
      `💓 <b>ACSB 24/7 Scanner Heartbeat (6H Report)</b>`,
      `• <b>Uptime:</b> ${formatDuration(now - this.startedAtMs)}`,
      `• <b>Pairs Scanned (Total / Last):</b> ${this.state.stats.totalPairsScanned.toLocaleString()} / ${this.config.symbols.length}`,
      `• <b>Signals Generated:</b> ${this.state.stats.totalSignalsGenerated}`,
      `• <b>Active Trades / Cap:</b> ${this.state.activeTrades.length} / ${this.config.maxActiveSignals}`,
      `• <b>Active Cooldowns:</b> ${activeCooldownCount} pairs`,
      `• <b>Error Count:</b> ${this.state.stats.errorCount}`,
      `• <b>Forward-Test Win Rate:</b> ${perf.winRatePct.toFixed(1)}% (${perf.wins}W/${perf.losses}L) · <b>PF:</b> ${perf.profitFactor.toFixed(2)}`
    ].join('\n');

    await this.sendTelegram(html, { adminOnly: false, silent: true });
    this.state.stats.lastHeartbeatAt = now;
  }

  private pruneAndCountCooldowns(now = Date.now()): number {
    const next: Record<string, number> = {};
    for (const [sym, expiresAt] of Object.entries(this.state.cooldowns)) {
      if (expiresAt > now) next[sym] = expiresAt;
    }
    this.state.cooldowns = next;
    return Object.keys(next).length;
  }

  private async updateOpenTradesWithPrices(livePrices: Record<string, number>): Promise<boolean> {
    const now = Date.now();
    let mutated = false;
    const stillActive: ForwardTestTrade[] = [];
    const newlyClosed: ForwardTestTrade[] = [];

    for (const trade of this.state.activeTrades) {
      const px = livePrices[trade.symbol];
      if (!Number.isFinite(px) || px <= 0) {
        stillActive.push(trade);
        continue;
      }

      const prevLast = trade.lastPrice;
      trade.lastPrice = px;
      trade.highestPrice = Math.max(trade.highestPrice, px);
      trade.lowestPrice = Math.min(trade.lowestPrice, px);
      trade.updatedAt = now;

      const isLong = trade.direction === 'LONG';
      const slTriggered = isLong ? px <= trade.stopLoss : px >= trade.stopLoss;

      if (slTriggered && !trade.slHit) {
        trade.slHit = true;
        trade.slHitAt = now;
        trade.status = 'SL_HIT';
        trade.closedAt = now;
        trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
        trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
        trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
        newlyClosed.push(trade);
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'SL_HIT');
        continue;
      }

      if (!trade.tp1Hit && (isLong ? px >= trade.tp1 : px <= trade.tp1)) {
        trade.tp1Hit = true;
        trade.tp1HitAt = now;
        trade.status = 'TP1_HIT';
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'TP1_HIT');
      }

      if (!trade.tp2Hit && (isLong ? px >= trade.tp2 : px <= trade.tp2)) {
        trade.tp2Hit = true;
        trade.tp2HitAt = now;
        trade.status = 'TP2_HIT';
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'TP2_HIT');
      }

      if (!trade.tp3Hit && (isLong ? px >= trade.tp3 : px <= trade.tp3)) {
        trade.tp3Hit = true;
        trade.tp3HitAt = now;
        trade.status = 'TP3_HIT';
        trade.closedAt = now;
        trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
        trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
        trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
        newlyClosed.push(trade);
        mutated = true;
        await this.emitTelegramTradeUpdate(trade, 'TP3_HIT');
        continue;
      }

      // Refresh live unrealized mark-to-market net PnL
      trade.grossPnlPct = computeForwardTradeGrossPct(trade, px);
      trade.netPnlPct = Number((trade.grossPnlPct - trade.feePct).toFixed(4));
      trade.netPnlUsd = Number(((PAPER_NOTIONAL_USD * trade.netPnlPct) / 100).toFixed(2));
      if (Math.abs(px - prevLast) / Math.max(1e-9, prevLast) >= 0.002) {
        mutated = true;
      }
      stillActive.push(trade);
    }

    if (newlyClosed.length > 0) {
      this.state.activeTrades = stillActive;
      this.state.closedTrades = [...newlyClosed, ...this.state.closedTrades].slice(0, 250);
    }

    return mutated;
  }

  public async monitorOpenTradePrices(): Promise<void> {
    await this.ensureInitialized();
    if (this.priceMonitorInFlight || this.state.activeTrades.length === 0) return;
    this.priceMonitorInFlight = true;
    try {
      const syms = Array.from(new Set(this.state.activeTrades.map((t) => t.symbol)));
      const prices = await this.exchange.fetchLivePrices(syms);
      const changed = await this.updateOpenTradesWithPrices(prices);
      if (changed) {
        await this.saveState();
      }
    } catch (err: any) {
      console.warn('[ScannerService] Price monitor pass error:', err?.message || err);
    } finally {
      this.priceMonitorInFlight = false;
    }
  }

  public async runSingleScan(): Promise<{
    scanned: number;
    emitted: number;
    activeCount: number;
    durationMs: number;
  }> {
    await this.ensureInitialized();
    if (this.scanInFlight) {
      return {
        scanned: 0,
        emitted: 0,
        activeCount: this.state.activeTrades.length,
        durationMs: 0
      };
    }

    this.scanInFlight = true;
    const scanStart = Date.now();
    let scannedCount = 0;
    let emittedCount = 0;

    try {
      this.pruneAndCountCooldowns(scanStart);
      const livePrices = await this.exchange.fetchLivePrices(this.config.symbols);

      if (Object.keys(livePrices).length === 0) {
        await this.notifyAdminError('exchange_ticker_feed', 'Failed to fetch live prices from all exchange mirrors');
      } else {
        await this.updateOpenTradesWithPrices(livePrices);
      }

      const activeSymbols = new Set(this.state.activeTrades.map((t) => t.symbol));
      const candidateResults: StrategyEvaluationResult[] = [];

      for (const symbol of this.config.symbols) {
        try {
          const [candlesPrimary, candles1h, candles4h] = await Promise.all([
            this.exchange.fetchKlines(symbol, this.config.entryTimeframe, 220),
            this.exchange.fetchKlines(symbol, '1h', 220),
            this.exchange.fetchKlines(symbol, '4h', 220)
          ]);

          scannedCount += 1;
          const evalResult = evaluateMultiConfluenceSignal({
            symbol,
            candlesPrimary,
            candles1h,
            candles4h,
            livePrice: livePrices[symbol],
            config: {
              entryTimeframe: this.config.entryTimeframe,
              minConfluenceScore: this.config.minConfluenceScore,
              minRiskReward: this.config.minRiskReward,
              minAdx: this.config.minAdx
            }
          });

          const cooldownExpires = this.state.cooldowns[symbol] || 0;
          const cooldownRemainingMs = Math.max(0, cooldownExpires - Date.now());
          const alreadyActive = activeSymbols.has(symbol);

          let statusLabel = 'SCANNING';
          if (alreadyActive) {
            statusLabel = 'ACTIVE TRADE';
          } else if (cooldownRemainingMs > 0) {
            statusLabel = `COOLDOWN (${Math.ceil(cooldownRemainingMs / 60_000)}m)`;
          } else if (evalResult.passed) {
            statusLabel = `SIGNAL READY (${evalResult.direction})`;
          } else if (evalResult.adx14 < this.config.minAdx) {
            statusLabel = 'ADX < 20 CHOP';
          } else if (evalResult.htfBias === 'NEUTRAL') {
            statusLabel = 'HTF CONFLICT';
          } else {
            statusLabel = `SCORE ${evalResult.confluenceScore}/${this.config.minConfluenceScore}`;
          }

          this.state.latestVerdicts[symbol] = {
            symbol: evalResult.symbol,
            pair: evalResult.pair,
            livePrice: evalResult.livePrice,
            timeframe: evalResult.timeframe,
            htfBias: evalResult.htfBias,
            htf1hBias: evalResult.htf1h?.bias || 'NEUTRAL',
            htf4hBias: evalResult.htf4h?.bias || 'NEUTRAL',
            direction: evalResult.direction,
            confluenceScore: evalResult.confluenceScore,
            adx14: evalResult.adx14,
            rsi14: evalResult.rsi14,
            volumeRatio: evalResult.volumeRatio,
            rrRatio: evalResult.rrRatio,
            smcStructure: evalResult.smcStructure,
            passed: evalResult.passed,
            cooldownRemainingMs,
            statusLabel,
            blockReasons: evalResult.blockReasons,
            evaluatedAt: evalResult.evaluatedAt
          };

          if (evalResult.passed && !alreadyActive && cooldownRemainingMs === 0 && evalResult.direction) {
            candidateResults.push(evalResult);
          }
        } catch (pairErr: any) {
          console.warn(`[ScannerService] Failed scanning ${symbol}: ${pairErr?.message || pairErr}`);
        }
      }

      // Rank qualifying setups highest Confluence Score first and enforce maxActiveSignals cap
      candidateResults.sort((a, b) => b.confluenceScore - a.confluenceScore);

      for (const setup of candidateResults) {
        if (this.state.activeTrades.length >= this.config.maxActiveSignals) {
          break;
        }
        if (!setup.direction) continue;

        const now = Date.now();
        const feePct = this.config.roundTripFeePct;
        const trade: ForwardTestTrade = {
          id: `ft-${setup.symbol.toLowerCase()}-${now}`,
          symbol: setup.symbol,
          pair: setup.pair,
          direction: setup.direction,
          timeframe: setup.timeframe,
          confluenceScore: setup.confluenceScore,
          pillars: setup.pillars,
          alignedIndicators: setup.alignedIndicators,
          reasoning: setup.reasoningSummary,
          entryPrice: setup.entryPrice,
          entryLow: setup.entryLow,
          entryHigh: setup.entryHigh,
          stopLoss: setup.stopLoss,
          tp1: setup.tp1,
          tp2: setup.tp2,
          tp3: setup.tp3,
          rrRatio: setup.rrRatio,
          rrTp3Ratio: setup.rrTp3Ratio,
          status: 'ACTIVE',
          tp1Hit: false,
          tp1HitAt: null,
          tp2Hit: false,
          tp2HitAt: null,
          tp3Hit: false,
          tp3HitAt: null,
          slHit: false,
          slHitAt: null,
          highestPrice: setup.entryPrice,
          lowestPrice: setup.entryPrice,
          lastPrice: setup.entryPrice,
          feePct,
          grossPnlPct: 0,
          netPnlPct: Number((-feePct).toFixed(4)),
          netPnlUsd: Number(((-PAPER_NOTIONAL_USD * feePct) / 100).toFixed(2)),
          openedAt: now,
          closedAt: null,
          updatedAt: now
        };

        this.state.activeTrades.unshift(trade);
        this.state.cooldowns[setup.symbol] = now + this.config.coinCooldownMs;
        this.state.stats.totalSignalsGenerated += 1;
        emittedCount += 1;

        if (this.state.latestVerdicts[setup.symbol]) {
          this.state.latestVerdicts[setup.symbol].statusLabel = 'ACTIVE TRADE';
          this.state.latestVerdicts[setup.symbol].cooldownRemainingMs = this.config.coinCooldownMs;
        }

        await this.emitTelegramSignal(trade);
      }

      const durationMs = Date.now() - scanStart;
      this.state.stats.scanCycles += 1;
      this.state.stats.totalPairsScanned += scannedCount;
      this.state.stats.lastScanAt = Date.now();
      this.state.stats.lastScanDurationMs = durationMs;

      await this.maybeSendHeartbeat(false);
      await this.saveState();

      return {
        scanned: scannedCount,
        emitted: emittedCount,
        activeCount: this.state.activeTrades.length,
        durationMs
      };
    } catch (err: any) {
      await this.notifyAdminError('scanner_cycle', err?.message || 'Unexpected scan cycle error');
      await this.saveState();
      return {
        scanned: scannedCount,
        emitted: emittedCount,
        activeCount: this.state.activeTrades.length,
        durationMs: Date.now() - scanStart
      };
    } finally {
      this.scanInFlight = false;
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    console.log(
      `[ScannerService] Starting 24/7 loop (${this.config.symbols.length} pairs, ${this.config.entryTimeframe}, interval=${this.config.scanIntervalMs / 1000}s, cooldown=${this.config.coinCooldownMs / 3_600_000}h, maxActive=${this.config.maxActiveSignals}).`
    );

    const scheduleScan = async () => {
      if (!this.running) return;
      await this.runSingleScan();
      if (!this.running) return;
      this.scanTimer = setTimeout(scheduleScan, this.config.scanIntervalMs);
    };

    const schedulePriceMonitor = async () => {
      if (!this.running) return;
      await this.monitorOpenTradePrices();
      if (!this.running) return;
      this.priceTimer = setTimeout(schedulePriceMonitor, this.config.priceMonitorIntervalMs);
    };

    this.scanTimer = setTimeout(scheduleScan, 1_500);
    this.priceTimer = setTimeout(schedulePriceMonitor, this.config.priceMonitorIntervalMs);
  }

  public stop(): void {
    this.running = false;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    if (this.priceTimer) clearTimeout(this.priceTimer);
    this.scanTimer = null;
    this.priceTimer = null;
  }

  public updateConfig(partial: {
    entryTimeframe?: EntryTimeframe;
    scanIntervalMs?: number;
    coinCooldownHours?: number;
    maxActiveSignals?: number;
    minConfluenceScore?: number;
    minRiskReward?: number;
  }): ScannerConfigState {
    if (partial.entryTimeframe === '5m' || partial.entryTimeframe === '15m') {
      this.config.entryTimeframe = partial.entryTimeframe;
    }
    if (Number.isFinite(partial.scanIntervalMs)) {
      this.config.scanIntervalMs = Math.max(15_000, Math.min(3_600_000, Number(partial.scanIntervalMs)));
    }
    if (Number.isFinite(partial.coinCooldownHours)) {
      this.config.coinCooldownMs = Math.max(60_000, Math.min(48 * 3_600_000, Number(partial.coinCooldownHours) * 3_600_000));
    }
    if (Number.isFinite(partial.maxActiveSignals)) {
      this.config.maxActiveSignals = Math.max(1, Math.min(20, Math.round(Number(partial.maxActiveSignals))));
    }
    if (Number.isFinite(partial.minConfluenceScore)) {
      this.config.minConfluenceScore = Math.max(50, Math.min(99, Math.round(Number(partial.minConfluenceScore))));
    }
    if (Number.isFinite(partial.minRiskReward)) {
      this.config.minRiskReward = Math.max(1.2, Math.min(6.0, Number(partial.minRiskReward)));
    }
    return { ...this.config };
  }

  public async getStatusSnapshotAsync() {
    if (!this.running) {
      await this.loadState();
    }
    return this.getStatusSnapshot();
  }

  public async getPerformanceSummaryAsync() {
    if (!this.running) {
      await this.loadState();
    }
    return this.getPerformanceSummary();
  }

  public getStatusSnapshot() {
    const now = Date.now();
    const activeCooldowns = Object.entries(this.state.cooldowns)
      .filter(([, exp]) => exp > now)
      .map(([symbol, expiresAt]) => ({
        symbol,
        expiresAt,
        remainingMs: expiresAt - now
      }))
      .sort((a, b) => a.remainingMs - b.remainingMs);

    const verdicts = Object.values(this.state.latestVerdicts).sort((a, b) => {
      if (a.passed !== b.passed) return a.passed ? -1 : 1;
      return b.confluenceScore - a.confluenceScore;
    });

    return {
      running: this.running,
      scanInFlight: this.scanInFlight,
      uptimeMs: now - this.startedAtMs,
      uptimeLabel: formatDuration(now - this.startedAtMs),
      config: {
        ...this.config,
        coinCooldownHours: Number((this.config.coinCooldownMs / 3_600_000).toFixed(2)),
        heartbeatIntervalHours: Number((this.config.heartbeatIntervalMs / 3_600_000).toFixed(2))
      },
      stats: {
        ...this.state.stats,
        activeSignalsCount: this.state.activeTrades.length,
        closedTradesCount: this.state.closedTrades.length,
        activeCooldownsCount: activeCooldowns.length
      },
      activeCooldowns,
      exchangeHealth: { ...this.exchange.stats },
      verdicts,
      firestoreConnected: Boolean(this.db),
      telegramConfigured: Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim() && (process.env.TELEGRAM_CHAT_ID || '').trim())
    };
  }

  public getPerformanceSummary() {
    const closed = this.state.closedTrades;
    const active = this.state.activeTrades;

    let wins = 0;
    let losses = 0;
    let grossProfitPct = 0;
    let grossLossPctAbs = 0;
    let totalRealizedNetPct = 0;
    let totalRealizedNetUsd = 0;
    let totalFeesPaidPct = 0;

    // Sort oldest -> newest for exact equity curve & Max Drawdown calculation
    const chronological = [...closed].sort((a, b) => (a.closedAt || a.openedAt) - (b.closedAt || b.openedAt));
    let cumulativePct = 0;
    let peakPct = 0;
    let maxDrawdownPct = 0;
    const equityCurve: Array<{ time: number; equityPct: number; pair: string; netPnlPct: number }> = [];

    const indicatorMap = new Map<
      string,
      { trades: number; wins: number; losses: number; sumNetPct: number; sumNetUsd: number; grossWin: number; grossLossAbs: number }
    >();

    const pillarAccum = {
      trend: { sum: 0, count: 0, wins: 0 },
      momentum: { sum: 0, count: 0, wins: 0 },
      volatility: { sum: 0, count: 0, wins: 0 },
      volume: { sum: 0, count: 0, wins: 0 },
      structure: { sum: 0, count: 0, wins: 0 }
    };

    for (const trade of chronological) {
      const isWin = trade.netPnlPct > 0;
      if (isWin) {
        wins += 1;
        grossProfitPct += trade.netPnlPct;
      } else {
        losses += 1;
        grossLossPctAbs += Math.abs(trade.netPnlPct);
      }
      totalRealizedNetPct += trade.netPnlPct;
      totalRealizedNetUsd += trade.netPnlUsd;
      totalFeesPaidPct += trade.feePct;

      cumulativePct += trade.netPnlPct;
      if (cumulativePct > peakPct) peakPct = cumulativePct;
      const dd = peakPct - cumulativePct;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;

      equityCurve.push({
        time: trade.closedAt || trade.updatedAt,
        equityPct: Number(cumulativePct.toFixed(2)),
        pair: trade.pair,
        netPnlPct: Number(trade.netPnlPct.toFixed(2))
      });

      const tags = trade.alignedIndicators.length > 0 ? trade.alignedIndicators : ['Multi-Confluence'];
      for (const rawTag of tags) {
        const tag = rawTag.replace(/\(\d+\.?\d*\)/g, '').replace(/\d+\.?\d*x/, '').trim();
        const prev = indicatorMap.get(tag) || {
          trades: 0,
          wins: 0,
          losses: 0,
          sumNetPct: 0,
          sumNetUsd: 0,
          grossWin: 0,
          grossLossAbs: 0
        };
        prev.trades += 1;
        if (isWin) {
          prev.wins += 1;
          prev.grossWin += trade.netPnlPct;
        } else {
          prev.losses += 1;
          prev.grossLossAbs += Math.abs(trade.netPnlPct);
        }
        prev.sumNetPct += trade.netPnlPct;
        prev.sumNetUsd += trade.netPnlUsd;
        indicatorMap.set(tag, prev);
      }

      if (trade.pillars) {
        if (trade.pillars.trendScore > 0) {
          pillarAccum.trend.sum += trade.pillars.trendScore;
          pillarAccum.trend.count += 1;
          if (isWin) pillarAccum.trend.wins += 1;
        }
        if (trade.pillars.momentumScore > 0) {
          pillarAccum.momentum.sum += trade.pillars.momentumScore;
          pillarAccum.momentum.count += 1;
          if (isWin) pillarAccum.momentum.wins += 1;
        }
        if (trade.pillars.volatilityScore > 0) {
          pillarAccum.volatility.sum += trade.pillars.volatilityScore;
          pillarAccum.volatility.count += 1;
          if (isWin) pillarAccum.volatility.wins += 1;
        }
        if (trade.pillars.volumeScore > 0) {
          pillarAccum.volume.sum += trade.pillars.volumeScore;
          pillarAccum.volume.count += 1;
          if (isWin) pillarAccum.volume.wins += 1;
        }
        if (trade.pillars.structureScore > 0) {
          pillarAccum.structure.sum += trade.pillars.structureScore;
          pillarAccum.structure.count += 1;
          if (isWin) pillarAccum.structure.wins += 1;
        }
      }
    }

    const totalClosed = wins + losses;
    const winRatePct = totalClosed > 0 ? Number(((wins / totalClosed) * 100).toFixed(1)) : 0;
    const profitFactor =
      grossLossPctAbs > 0
        ? Number((grossProfitPct / grossLossPctAbs).toFixed(2))
        : grossProfitPct > 0
        ? Number(grossProfitPct.toFixed(2))
        : 0;

    const unrealizedNetPnlPct = Number(
      active.reduce((acc, t) => acc + t.netPnlPct, 0).toFixed(2)
    );
    const unrealizedNetPnlUsd = Number(
      active.reduce((acc, t) => acc + t.netPnlUsd, 0).toFixed(2)
    );

    const indicatorBreakdown: IndicatorPerformanceRow[] = Array.from(indicatorMap.entries())
      .map(([indicator, row]) => ({
        indicator,
        trades: row.trades,
        wins: row.wins,
        losses: row.losses,
        winRatePct: row.trades > 0 ? Number(((row.wins / row.trades) * 100).toFixed(1)) : 0,
        avgNetPnlPct: row.trades > 0 ? Number((row.sumNetPct / row.trades).toFixed(2)) : 0,
        profitFactor:
          row.grossLossAbs > 0
            ? Number((row.grossWin / row.grossLossAbs).toFixed(2))
            : row.grossWin > 0
            ? Number(row.grossWin.toFixed(2))
            : 0,
        totalNetPnlUsd: Number(row.sumNetUsd.toFixed(2))
      }))
      .sort((a, b) => b.trades - a.trades || b.winRatePct - a.winRatePct);

    const strategyBreakdown: StrategyPillarPerformanceRow[] = [
      {
        pillar: 'Trend (EMA Ribbon + SuperTrend)',
        avgScore: pillarAccum.trend.count ? Number((pillarAccum.trend.sum / pillarAccum.trend.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.trend.count ? Number(((pillarAccum.trend.wins / pillarAccum.trend.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.trend.count
      },
      {
        pillar: 'Momentum (RSI + MACD)',
        avgScore: pillarAccum.momentum.count ? Number((pillarAccum.momentum.sum / pillarAccum.momentum.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.momentum.count ? Number(((pillarAccum.momentum.wins / pillarAccum.momentum.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.momentum.count
      },
      {
        pillar: 'Volatility & ADX (>=20 Gate)',
        avgScore: pillarAccum.volatility.count ? Number((pillarAccum.volatility.sum / pillarAccum.volatility.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.volatility.count ? Number(((pillarAccum.volatility.wins / pillarAccum.volatility.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.volatility.count
      },
      {
        pillar: 'Liquidity (Vol Spike + VWAP)',
        avgScore: pillarAccum.volume.count ? Number((pillarAccum.volume.sum / pillarAccum.volume.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.volume.count ? Number(((pillarAccum.volume.wins / pillarAccum.volume.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.volume.count
      },
      {
        pillar: 'Structure (SMC BOS / CHoCH)',
        avgScore: pillarAccum.structure.count ? Number((pillarAccum.structure.sum / pillarAccum.structure.count).toFixed(1)) : 0,
        winRatePct: pillarAccum.structure.count ? Number(((pillarAccum.structure.wins / pillarAccum.structure.count) * 100).toFixed(1)) : 0,
        trades: pillarAccum.structure.count
      }
    ];

    return {
      mode: 'FORWARD_TEST_PAPER',
      paperNotionalPerTradeUsd: PAPER_NOTIONAL_USD,
      roundTripFeePct: this.config.roundTripFeePct,
      totalClosed,
      wins,
      losses,
      activeCount: active.length,
      winRatePct,
      profitFactor,
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      realizedNetPnlPct: Number(totalRealizedNetPct.toFixed(2)),
      realizedNetPnlUsd: Number(totalRealizedNetUsd.toFixed(2)),
      unrealizedNetPnlPct,
      unrealizedNetPnlUsd,
      totalFeesPaidPct: Number(totalFeesPaidPct.toFixed(2)),
      activeTrades: active,
      closedTrades: closed.slice(0, 60),
      equityCurve,
      indicatorBreakdown,
      strategyBreakdown,
      updatedAt: this.state.updatedAt
    };
  }
}

export const acsbScannerService = new AcsbScannerService();
