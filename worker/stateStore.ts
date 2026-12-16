import fs from 'node:fs/promises';
import path from 'node:path';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';
import type {
  MasterConfluenceResult,
  DashboardIndicatorCardSchema
} from '../src/engine/unifiedConfluence';
import type {
  CoreIndicatorId,
  MultiAgentPipelineResult
} from '../src/engine/multiAgentEngine';

const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';
const STATE_BACKUP_PATH = path.resolve(process.cwd(), 'data', 'confluence-state.json');

export interface TrackedTradeRecord {
  id: string;
  symbol: string;
  pair: string;
  direction: 'LONG' | 'SHORT';
  timeframe: string;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  atr14: number;
  masterScore: number;
  confidencePercent: number;
  confluenceReasons: string[];
  riskPct?: number;
  regime?: string;
  oiRegime?: string;
  fundingZScore?: number | null;
  avwapSummary?: string;
  status: 'RUN' | 'TP1' | 'TP2' | 'SL';
  tp1HitAt?: number;
  closedAt?: number;
  pnlR?: number;
  rootCauseTag?: string;
  diagnosticNote?: string;
  createdAt: number;
}

export interface PersistedConfluenceState {
  activeTrades: TrackedTradeRecord[];
  closedTrades: TrackedTradeRecord[];
  failedSignalsLog: Array<{
    id: string;
    pair: string;
    timeframe: string;
    direction: 'LONG' | 'SHORT';
    entryPrice: number;
    stopLossPrice: number;
    rootCauseTag: string;
    diagnosticNote?: string;
    timestamp: number;
  }>;
  cardSchemas: DashboardIndicatorCardSchema[];
  voteWeights: Partial<Record<CoreIndicatorId, number>>;
  appliedFixes?: Record<
    string,
    {
      voteWeight: number;
      minVolumeMultiplier?: number;
      require4HTrend?: boolean;
      note: string;
      appliedAt: number;
    }
  >;
  allTimeStats: {
    wins: number;
    losses: number;
    winRatePct: number;
    totalClosed: number;
  };
  updatedAt: number;
}

export class ConfluenceStateStore {
  private db: Firestore | null = null;
  private telegramToken: string;
  private telegramChatId: string;

  constructor() {
    this.telegramToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    this.telegramChatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    this.initFirebaseAdmin();
  }

  private initFirebaseAdmin(): void {
    try {
      const saJson = process.env.FIREBASE_SERVICE_ACCOUNT;
      if (!saJson) {
        console.warn('[StateStore] FIREBASE_SERVICE_ACCOUNT not set — using local JSON persistence fallback.');
        return;
      }
      const parsed = JSON.parse(saJson);
      const app =
        getApps().length > 0
          ? getApp()
          : initializeApp({
              credential: cert(parsed),
              projectId: FIREBASE_PROJECT_ID
            });
      this.db = getFirestore(app);
      console.log('[StateStore] Firebase Admin Firestore connected (project: acsb-crypto-bot)');
    } catch (err) {
      console.error('[StateStore] Failed to initialize Firebase Admin:', err);
      this.db = null;
    }
  }

  public async loadState(): Promise<PersistedConfluenceState> {
    if (this.db) {
      try {
        const snap = await this.db.collection('acsb_multi_agent_state').doc('master').get();
        if (snap.exists) {
          const d = snap.data() as PersistedConfluenceState;
          return {
            activeTrades: Array.isArray(d.activeTrades) ? d.activeTrades : [],
            closedTrades: Array.isArray(d.closedTrades) ? d.closedTrades : [],
            failedSignalsLog: Array.isArray(d.failedSignalsLog) ? d.failedSignalsLog : [],
            cardSchemas: Array.isArray(d.cardSchemas) ? d.cardSchemas : [],
            voteWeights: d.voteWeights || {},
            allTimeStats: d.allTimeStats || { wins: 0, losses: 0, winRatePct: 0, totalClosed: 0 },
            updatedAt: d.updatedAt || Date.now()
          };
        }
      } catch (err) {
        console.warn('[StateStore] Firestore read warning:', err);
      }
    }

    try {
      const raw = await fs.readFile(STATE_BACKUP_PATH, 'utf8');
      const parsed = JSON.parse(raw) as PersistedConfluenceState;
      return {
        ...parsed,
        voteWeights: parsed.voteWeights || {}
      };
    } catch {
      return {
        activeTrades: [],
        closedTrades: [],
        failedSignalsLog: [],
        cardSchemas: [],
        voteWeights: {},
        allTimeStats: { wins: 0, losses: 0, winRatePct: 0, totalClosed: 0 },
        updatedAt: Date.now()
      };
    }
  }

  public async saveState(state: PersistedConfluenceState): Promise<void> {
    state.updatedAt = Date.now();
    try {
      await fs.mkdir(path.dirname(STATE_BACKUP_PATH), { recursive: true });
      await fs.writeFile(STATE_BACKUP_PATH, JSON.stringify(state, null, 2), 'utf8');
    } catch {
      // Non-fatal backup write failure
    }

    if (this.db) {
      try {
        await this.db
          .collection('acsb_multi_agent_state')
          .doc('master')
          .set(
            {
              ...state,
              syncedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
      } catch (err) {
        console.warn('[StateStore] Firestore save warning:', err);
      }
    }
  }

  public async saveLatestSnapshot(
    result: MasterConfluenceResult,
    multiAgent?: MultiAgentPipelineResult
  ): Promise<void> {
    if (!this.db) return;
    try {
      await this.db
        .collection('acsb_confluence_snapshots')
        .doc(result.symbol)
        .set(
          {
            symbol: result.symbol,
            timeframe: result.timeframe,
            masterScore: result.masterScore,
            confidencePercent: result.confidencePercent,
            action: result.action,
            regime: result.regime,
            adx14: result.adx14,
            mtfGate: result.mtfGate,
            cvdDivergence: result.cvdDivergence,
            riskLevels: result.riskLevels,
            confluenceReasons: result.confluenceReasons,
            computeLatencyMs: result.computeLatencyMs,
            multiAgentVerdict: multiAgent
              ? {
                  regime: multiAgent.agent1Regime.regime,
                  gatekeeperApproved: multiAgent.agent2Gatekeeper.approved,
                  vetoed: multiAgent.agent2Gatekeeper.vetoed,
                  vetoReasons: multiAgent.agent2Gatekeeper.vetoReasons,
                  finalAction: multiAgent.agent2Gatekeeper.finalAction,
                  oiRegime: multiAgent.agent2Gatekeeper.oiMatrix.regime,
                  fundingZScore: multiAgent.agent2Gatekeeper.fundingTrap.zScore,
                  finalRiskPct: multiAgent.agent4Execution.finalRiskPct
                }
              : null,
            updatedAt: FieldValue.serverTimestamp()
          },
          { merge: true }
        );
    } catch {
      // Non-fatal snapshot sync failure
    }
  }

  public async sendTelegramAlert(trade: TrackedTradeRecord): Promise<boolean> {
    if (!this.telegramToken || !this.telegramChatId) return false;
    const isLong = trade.direction === 'LONG';
    const header = isLong ? '🟢 <b>STRONG BUY SIGNAL</b>' : '🔴 <b>STRONG SELL SIGNAL</b>';
    const fmt = (p: number) => (p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6));

    const reasonsText = trade.confluenceReasons.map((r) => `• ${r}`).join('\n');
    const html = [
      `${header} · <b>${trade.pair}</b> (${trade.timeframe})`,
      ``,
      `📊 <b>Score:</b> ${trade.masterScore >= 0 ? '+' : ''}${trade.masterScore} (${trade.confidencePercent}% Conf) · <b>Risk:</b> ${trade.riskPct ?? 1.0}%`,
      `🧠 <b>Regime:</b> ${trade.regime || 'TRENDING'} · <b>OI:</b> ${trade.oiRegime || 'NEUTRAL'}`,
      trade.fundingZScore !== undefined && trade.fundingZScore !== null
        ? `⚡ <b>Funding Z:</b> ${trade.fundingZScore.toFixed(2)} · ${trade.avwapSummary || 'AVWAP Aligned'}`
        : `⚡ <b>AVWAP:</b> ${trade.avwapSummary || 'Aligned'}`,
      ``,
      `🎯 <b>Entry (EP):</b> $${fmt(trade.entryPrice)}`,
      `✅ <b>TP1 (2.0x ATR):</b> $${fmt(trade.tp1)}`,
      `🚀 <b>TP2 (3.5x ATR):</b> $${fmt(trade.tp2)}`,
      `🛑 <b>Stop Loss (1.5x ATR):</b> $${fmt(trade.stopLoss)}`,
      ``,
      `<b>Active Multi-Agent Clusters:</b>`,
      reasonsText || '• 4-Agent Z-Score + Derivatives Confluence',
      ``,
      `<i>Asraful Crypto Signal · Multi-Agent Quant Engine</i>`
    ].join('\n');

    return this.postTelegram(html, false);
  }

  public async sendTelegramHeartbeat(summary: {
    pairsMonitored: number;
    activeTrades: number;
    winRatePct: number;
    wsProvider: string;
  }): Promise<boolean> {
    if (!this.telegramToken || !this.telegramChatId) return false;
    const html = [
      `💓 <b>ACSB 24/7 Worker Hourly Healthcheck</b>`,
      `• Stream: <code>${summary.wsProvider}</code> (${summary.pairsMonitored} pairs)`,
      `• Active Signals: ${summary.activeTrades}`,
      `• All-Time Win Rate: ${summary.winRatePct.toFixed(1)}%`
    ].join('\n');
    return this.postTelegram(html, true);
  }

  private async postTelegram(html: string, disableNotification: boolean): Promise<boolean> {
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${this.telegramToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: this.telegramChatId,
            text: html,
            parse_mode: 'HTML',
            disable_notification: disableNotification
          })
        }
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}
