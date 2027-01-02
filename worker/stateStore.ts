import fs from 'node:fs/promises';
import path from 'node:path';
import { initializeApp, getApps, getApp, cert, type App } from 'firebase-admin/app';
import { getFirestore, initializeFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';
import type {
  MasterConfluenceResult,
  DashboardIndicatorCardSchema
} from '../src/engine/unifiedConfluence';
import type {
  CoreIndicatorId,
  MultiAgentPipelineResult
} from '../src/engine/multiAgentEngine';
import { buildNewSignalTelegramMessage } from '../telegramDeepLinks.js';

const FIREBASE_PROJECT_ID = 'acsb-crypto-bot';
const STATE_BACKUP_PATH = path.resolve(process.cwd(), 'data', 'confluence-state.json');

let adminFirestoreInstance: Firestore | null = null;

/**
 * Use REST transport (preferRest: true) so server-side Firestore works cleanly
 * through HTTP proxies without failing on gRPC HTTP/2 tunnel 502 errors.
 */
export function getOrCreateAdminFirestore(app: App): Firestore {
  if (adminFirestoreInstance) return adminFirestoreInstance;
  try {
    adminFirestoreInstance = initializeFirestore(app, { preferRest: true });
  } catch {
    adminFirestoreInstance = getFirestore(app);
  }
  return adminFirestoreInstance;
}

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

export interface IndicatorCalibrationEntry {
  indicatorId: string;
  name: string;
  cluster: string;
  recentOutcomes: boolean[];
  recentFalseVetoes: boolean[];
  wins: number;
  losses: number;
  falseVetoes: number;
  tpOpportunities: number;
  rollingWinRatePct: number;
  falseVetoRatePct: number;
  weightMultiplier: number;
  previousWeightMultiplier: number;
  vetoMode: 'HARD_VETO' | 'SOFT_WARNING';
  adjustmentLabel: string;
  lastUpdatedAt: number;
}

export interface LearnedCalibrationBadge {
  indicatorId: string;
  rollingWinRatePct: number;
  falseVetoRatePct: number;
  weightBefore: number;
  weightAfter: number;
  vetoMode: 'HARD_VETO' | 'SOFT_WARNING';
  adjustmentLabel: string;
  samples: number;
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
  calibrationMap?: Record<string, IndicatorCalibrationEntry>;
  calibrationAuditedIds?: string[];
  perTradeCalibrationSnapshots?: Record<string, Record<string, LearnedCalibrationBadge>>;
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

// Order-flow/CVD/VPVR, DOM/L2 liquidity, and Funding/OI (#24 ml_oi_regime, #31 ml_funding_skew) checks are delegated to DeltaRiver, Bookmap, and CoinGlass
const VETO_CAPABLE_INDICATORS = new Set([
  'smc_chop_14',
  'ml_btc_dump_guard',
  'vol_mean_rev_z'
]);

export function recordTradeCalibration(
  state: PersistedConfluenceState,
  params: {
    signalId: string;
    outcome: string;
    regimeFit: number;
    failedIndicators: Array<{
      indicatorId: string;
      name: string;
      cluster: string;
      failureMode?: string;
    }>;
    succeededIndicators: Array<{
      indicatorId: string;
      name: string;
      cluster: string;
    }>;
  }
): {
  perIndicator: Record<string, LearnedCalibrationBadge>;
  adjustedCount: number;
  downgradedVetoCount: number;
  boostedCount: number;
  alreadyAudited: boolean;
} {
  const signalId = String(params.signalId || '').trim();
  const calMap: Record<string, IndicatorCalibrationEntry> = { ...(state.calibrationMap || {}) };
  const auditedIds = Array.isArray(state.calibrationAuditedIds) ? [...state.calibrationAuditedIds] : [];
  const snapshots: Record<string, Record<string, LearnedCalibrationBadge>> = {
    ...(state.perTradeCalibrationSnapshots || {})
  };

  if (signalId && auditedIds.includes(signalId) && snapshots[signalId]) {
    const existingSnap = snapshots[signalId];
    const items = Object.values(existingSnap);
    return {
      perIndicator: existingSnap,
      adjustedCount: items.filter((x) => Math.abs(x.weightAfter - x.weightBefore) >= 0.02).length,
      downgradedVetoCount: items.filter((x) => x.adjustmentLabel.includes('Soft-Warning')).length,
      boostedCount: items.filter((x) => x.weightAfter > x.weightBefore + 0.02).length,
      alreadyAudited: true
    };
  }

  const outcomeIsTp = String(params.outcome || 'SL').toUpperCase().startsWith('TP');
  const regimeFit = Math.max(0.15, Math.min(1.0, Number.isFinite(params.regimeFit) ? params.regimeFit : 0.55));
  const now = Date.now();
  const tradeSnap: Record<string, LearnedCalibrationBadge> = {};

  const applyOutcome = (
    ind: { indicatorId: string; name: string; cluster: string; failureMode?: string },
    wasAccurate: boolean
  ) => {
    const id = ind.indicatorId;
    const prev: IndicatorCalibrationEntry = calMap[id] || {
      indicatorId: id,
      name: ind.name,
      cluster: ind.cluster,
      recentOutcomes: [],
      recentFalseVetoes: [],
      wins: 0,
      losses: 0,
      falseVetoes: 0,
      tpOpportunities: 0,
      rollingWinRatePct: 50,
      falseVetoRatePct: 0,
      weightMultiplier: 1.0,
      previousWeightMultiplier: 1.0,
      vetoMode: 'HARD_VETO',
      adjustmentLabel: 'Baseline: 1.00x',
      lastUpdatedAt: now
    };

    const weightBefore = Number(prev.weightMultiplier || 1.0);
    const prevVetoMode = prev.vetoMode || 'HARD_VETO';

    const recentOutcomes = [...prev.recentOutcomes, wasAccurate].slice(-20);
    const winsInWindow = recentOutcomes.filter(Boolean).length;
    const histAcc = winsInWindow / Math.max(1, recentOutcomes.length);
    const rollingWinRatePct = Math.round(histAcc * 100);

    const isFalseVeto = outcomeIsTp && !wasAccurate && (ind.failureMode === 'FALSE_VETO' || VETO_CAPABLE_INDICATORS.has(id));
    const recentFalseVetoes = outcomeIsTp
      ? [...prev.recentFalseVetoes, isFalseVeto].slice(-20)
      : [...prev.recentFalseVetoes];
    const fvCount = recentFalseVetoes.filter(Boolean).length;
    const falseVetoRatePct =
      recentFalseVetoes.length > 0 ? Math.round((fvCount / recentFalseVetoes.length) * 100) : prev.falseVetoRatePct;

    // Formula: Weight = 0.6 * Historical_Accuracy + 0.4 * Current_Regime_Fit
    const rawComposite = 0.6 * histAcc + 0.4 * regimeFit;
    let nextWeight = Number(Math.max(0.5, Math.min(1.38, rawComposite / 0.55)).toFixed(2));
    if (rollingWinRatePct < 45) {
      nextWeight = Number(Math.min(0.86, Math.max(0.5, nextWeight)).toFixed(2));
    } else if (rollingWinRatePct >= 60) {
      nextWeight = Number(Math.max(1.06, Math.min(1.38, nextWeight)).toFixed(2));
    }

    let nextVetoMode: 'HARD_VETO' | 'SOFT_WARNING' = prevVetoMode;
    if (falseVetoRatePct > 40) {
      nextVetoMode = 'SOFT_WARNING';
    } else if (outcomeIsTp && prevVetoMode === 'SOFT_WARNING' && falseVetoRatePct <= 25) {
      nextVetoMode = 'HARD_VETO';
    }

    let adjustmentLabel = `Calibrated: ${nextWeight.toFixed(2)}x`;
    if (prevVetoMode === 'HARD_VETO' && nextVetoMode === 'SOFT_WARNING') {
      adjustmentLabel = 'Downgraded: Hard-Veto → Soft-Warning';
    } else if (nextVetoMode === 'SOFT_WARNING' && VETO_CAPABLE_INDICATORS.has(id)) {
      adjustmentLabel = `Soft-Warning (${falseVetoRatePct}% False-Veto) · ${nextWeight.toFixed(2)}x`;
    } else if (nextWeight < weightBefore - 0.01) {
      adjustmentLabel = `Weight Adjusted: ${weightBefore.toFixed(2)}x → ${nextWeight.toFixed(2)}x`;
    } else if (nextWeight > weightBefore + 0.01) {
      adjustmentLabel = `Boosted: ${weightBefore.toFixed(2)}x → ${nextWeight.toFixed(2)}x`;
    }

    calMap[id] = {
      indicatorId: id,
      name: ind.name,
      cluster: ind.cluster,
      recentOutcomes,
      recentFalseVetoes,
      wins: prev.wins + (wasAccurate ? 1 : 0),
      losses: prev.losses + (wasAccurate ? 0 : 1),
      falseVetoes: prev.falseVetoes + (isFalseVeto ? 1 : 0),
      tpOpportunities: prev.tpOpportunities + (outcomeIsTp ? 1 : 0),
      rollingWinRatePct,
      falseVetoRatePct,
      weightMultiplier: nextWeight,
      previousWeightMultiplier: weightBefore,
      vetoMode: nextVetoMode,
      adjustmentLabel,
      lastUpdatedAt: now
    };

    tradeSnap[id] = {
      indicatorId: id,
      rollingWinRatePct,
      falseVetoRatePct,
      weightBefore,
      weightAfter: nextWeight,
      vetoMode: nextVetoMode,
      adjustmentLabel,
      samples: recentOutcomes.length
    };
  };

  for (const item of params.failedIndicators) {
    applyOutcome(item, false);
  }
  for (const item of params.succeededIndicators) {
    applyOutcome(item, true);
  }

  state.calibrationMap = calMap;
  if (signalId) {
    const nextIds = [...auditedIds.filter((x) => x !== signalId), signalId].slice(-80);
    state.calibrationAuditedIds = nextIds;
    snapshots[signalId] = tradeSnap;
    const prunedSnapshots: Record<string, Record<string, LearnedCalibrationBadge>> = {};
    for (const id of nextIds.slice(-40)) {
      if (snapshots[id]) prunedSnapshots[id] = snapshots[id];
    }
    state.perTradeCalibrationSnapshots = prunedSnapshots;
  }

  const badges = Object.values(tradeSnap);
  return {
    perIndicator: tradeSnap,
    adjustedCount: badges.filter((x) => Math.abs(x.weightAfter - x.weightBefore) >= 0.02).length,
    downgradedVetoCount: badges.filter((x) => x.adjustmentLabel.includes('Soft-Warning')).length,
    boostedCount: badges.filter((x) => x.weightAfter > x.weightBefore + 0.02).length,
    alreadyAudited: false
  };
}

export function getCalibrationMaps(state: PersistedConfluenceState): {
  historicalWinRates: Record<string, number>;
  vetoModes: Record<string, 'HARD_VETO' | 'SOFT_WARNING'>;
  weightMultipliers: Record<string, number>;
} {
  const historicalWinRates: Record<string, number> = {};
  const vetoModes: Record<string, 'HARD_VETO' | 'SOFT_WARNING'> = {};
  const weightMultipliers: Record<string, number> = {};

  for (const [id, entry] of Object.entries(state.calibrationMap || {})) {
    if (!entry) continue;
    historicalWinRates[id] = Math.max(0.15, Math.min(0.95, Number(entry.rollingWinRatePct || 50) / 100));
    vetoModes[id] = entry.vetoMode === 'SOFT_WARNING' ? 'SOFT_WARNING' : 'HARD_VETO';
    weightMultipliers[id] = Math.max(0.45, Math.min(1.45, Number(entry.weightMultiplier || 1.0)));
  }

  return { historicalWinRates, vetoModes, weightMultipliers };
}

const FIRESTORE_RETRY_COOLDOWN_MS = 10 * 60 * 1000;
const FIRESTORE_TRANSIENT_COOLDOWN_MS = 2 * 60 * 1000;
let firestoreDisabledUntilMs = 0;
let firestoreDisabledLogged = false;
let firestoreTransientLogged = false;

export function isFirestoreApiDisabledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown };
  const text = `${String(e.message || '')} ${String(e.details || '')}`;
  return (
    e.code === 7 ||
    e.code === 'permission-denied' ||
    /Cloud Firestore API has not been used|SERVICE_DISABLED|PERMISSION_DENIED/i.test(text)
  );
}

export function isFirestoreProxyOrNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown };
  const text = `${String(e.message || '')} ${String(e.details || '')}`;
  return (
    e.code === 14 ||
    e.code === 'unavailable' ||
    /502|503|504|ECONNRESET|ETIMEDOUT|ENOTFOUND|proxy|Failed to connect to firestore\.googleapis\.com/i.test(text)
  );
}

export function isFirestoreTemporarilyPaused(): boolean {
  return Date.now() < firestoreDisabledUntilMs;
}

export function reportFirestoreUnavailable(source: string, err: unknown): void {
  if (isFirestoreApiDisabledError(err)) {
    firestoreDisabledUntilMs = Date.now() + FIRESTORE_RETRY_COOLDOWN_MS;
    if (!firestoreDisabledLogged) {
      firestoreDisabledLogged = true;
      console.log(
        `[${source}] Cloud Firestore API is disabled for project ${FIREBASE_PROJECT_ID} — using local JSON persistence fallback (retrying in 10m). Enable it at https://console.developers.google.com/apis/api/firestore.googleapis.com/overview?project=${FIREBASE_PROJECT_ID}`
      );
    }
    return;
  }
  if (isFirestoreProxyOrNetworkError(err)) {
    firestoreDisabledUntilMs = Date.now() + FIRESTORE_TRANSIENT_COOLDOWN_MS;
    if (!firestoreTransientLogged) {
      firestoreTransientLogged = true;
      console.log(`[${source}] Firestore temporarily unreachable via proxy — using local JSON fallback (retrying in 2m).`);
    }
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`[${source}] Firestore unavailable, using local JSON fallback: ${msg}`);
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
        console.log('[StateStore] FIREBASE_SERVICE_ACCOUNT not set — using local JSON persistence fallback.');
        return;
      }
      const parsed = JSON.parse(saJson);
      if (typeof parsed.private_key === 'string' && !parsed.private_key.includes('\n')) {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      const app =
        getApps().length > 0
          ? getApp()
          : initializeApp({
              credential: cert(parsed),
              projectId: parsed.project_id || FIREBASE_PROJECT_ID
            });
      this.db = getOrCreateAdminFirestore(app);
      console.log('[StateStore] Firebase Admin Firestore connected via REST (project: acsb-crypto-bot)');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`[StateStore] Firebase Admin unavailable, using local JSON fallback: ${msg}`);
      this.db = null;
    }
  }

  public async loadState(): Promise<PersistedConfluenceState> {
    if (this.db && !isFirestoreTemporarilyPaused()) {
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
            calibrationMap: d.calibrationMap || {},
            calibrationAuditedIds: Array.isArray(d.calibrationAuditedIds) ? d.calibrationAuditedIds : [],
            perTradeCalibrationSnapshots: d.perTradeCalibrationSnapshots || {},
            appliedFixes: d.appliedFixes || {},
            allTimeStats: d.allTimeStats || { wins: 0, losses: 0, winRatePct: 0, totalClosed: 0 },
            updatedAt: d.updatedAt || Date.now()
          };
        }
      } catch (err) {
        reportFirestoreUnavailable('StateStore', err);
      }
    }

    try {
      const raw = await fs.readFile(STATE_BACKUP_PATH, 'utf8');
      const parsed = JSON.parse(raw) as PersistedConfluenceState;
      return {
        ...parsed,
        voteWeights: parsed.voteWeights || {},
        calibrationMap: parsed.calibrationMap || {},
        calibrationAuditedIds: Array.isArray(parsed.calibrationAuditedIds) ? parsed.calibrationAuditedIds : [],
        perTradeCalibrationSnapshots: parsed.perTradeCalibrationSnapshots || {}
      };
    } catch {
      return {
        activeTrades: [],
        closedTrades: [],
        failedSignalsLog: [],
        cardSchemas: [],
        voteWeights: {},
        calibrationMap: {},
        calibrationAuditedIds: [],
        perTradeCalibrationSnapshots: {},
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

    if (this.db && !isFirestoreTemporarilyPaused()) {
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
        reportFirestoreUnavailable('StateStore', err);
      }
    }
  }

  public async saveLatestSnapshot(
    result: MasterConfluenceResult,
    multiAgent?: MultiAgentPipelineResult
  ): Promise<void> {
    if (!this.db || isFirestoreTemporarilyPaused()) return;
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
    } catch (err) {
      reportFirestoreUnavailable('StateStore', err);
    }
  }

  public async sendTelegramAlert(trade: TrackedTradeRecord): Promise<boolean> {
    if (!this.telegramToken || !this.telegramChatId) return false;
    const fmt = (p: number) => (p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6));
    const movePct = (target: number) =>
      ((trade.direction === 'LONG' ? target - trade.entryPrice : trade.entryPrice - target) /
        Math.max(1e-9, trade.entryPrice)) *
      100;

    const msg = buildNewSignalTelegramMessage({
      signalId: trade.id,
      pair: trade.pair,
      timeframe: trade.timeframe,
      direction: trade.direction,
      leverageNum: 10,
      entryPrice: trade.entryPrice,
      entryRange: `$${fmt(trade.entryPrice)}`,
      stopLossPrice: trade.stopLoss,
      stopLossFormatted: `$${fmt(trade.stopLoss)}`,
      targets: [
        { level: 1, price: trade.tp1, priceFormatted: fmt(trade.tp1), expectedRoiPct: movePct(trade.tp1) * 10 },
        { level: 2, price: trade.tp2, priceFormatted: fmt(trade.tp2), expectedRoiPct: movePct(trade.tp2) * 10 }
      ],
      score: trade.confidencePercent,
      analysisSentiment: trade.direction === 'LONG' ? 'Bullish' : 'Bearish',
      reasonBreakdown: trade.confluenceReasons.join(' | ') || '4-Agent Z-Score + Derivatives Confluence'
    });

    return this.postTelegram(msg.html, false, msg.reply_markup);
  }

  public async sendTelegramHeartbeat(summary: {
    pairsMonitored: number;
    activeTrades: number;
    winRatePct: number;
    wsProvider: string;
  }): Promise<boolean> {
    if (!this.telegramToken || !this.telegramChatId) return false;
    const html = [
      `🤖 <b>Amtola Crypto Signal Bot (ACSB)</b>`,
      `📡 Source: 24/7 Server Bot`,
      `━━━━━━━━━━━━━━━━`,
      `💓 <b>Hourly Healthcheck</b>`,
      `• Stream: <code>${summary.wsProvider}</code> (${summary.pairsMonitored} pairs)`,
      `• Active Signals: ${summary.activeTrades}`,
      `• All-Time Win Rate: ${summary.winRatePct.toFixed(1)}%`
    ].join('\n');
    return this.postTelegram(html, true);
  }

  private async postTelegram(
    html: string,
    disableNotification: boolean,
    reply_markup?: Record<string, unknown>
  ): Promise<boolean> {
    try {
      const payload: Record<string, unknown> = {
        chat_id: this.telegramChatId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        disable_notification: Boolean(disableNotification)
      };
      if (reply_markup) {
        payload.reply_markup = reply_markup;
      }
      const res = await fetch(
        `https://api.telegram.org/bot${this.telegramToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}
