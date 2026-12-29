import React, { useState, useEffect, useCallback } from 'react';
import { useAppData } from '../context/AppDataContext';
import { MAX_ACTIVE_TRADES, formatActiveCapLabel } from '../utils/tradeOutcome';
import {
  Activity,
  RefreshCw,
  Sliders,
  ShieldCheck,
  ShieldAlert,
  Clock,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Layers,
  CheckCircle2,
  Send,
  Filter
} from 'lucide-react';

interface CooldownItem {
  symbol: string;
  expiresAt: number;
  remainingMs: number;
}

interface CoinScanVerdict {
  symbol: string;
  pair: string;
  livePrice: number;
  timeframe: '5m' | '15m';
  htfBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  htf1hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  direction: 'LONG' | 'SHORT' | null;
  confluenceScore: number;
  adx14: number;
  rsi14: number;
  volumeRatio: number;
  rrRatio: number;
  smcStructure: string;
  passed: boolean;
  cooldownRemainingMs: number;
  statusLabel: string;
  lockBadge?: string | null;
  blockReasons: string[];
  missingCriteria?: string[];
  evaluatedAt: number;
}

interface NearMissSummary {
  symbol: string;
  pair: string;
  direction: 'LONG' | 'SHORT' | null;
  confluenceScore: number;
  minConfluenceScore: number;
  missingScore: number;
  adx14: number;
  volumeRatio: number;
  rrRatio: number;
  htf1hBias: string;
  htf4hBias: string;
  missingCriteria: string[];
  blockReasons: string[];
}

interface ScanFunnelDiagnostics {
  cycleNumber: number;
  startedAt: number | null;
  completedAt: number | null;
  durationMs: number | null;
  totalPairsLoaded: number;
  pairsFetchedOk: number;
  pairsFetchFailed: number;
  fetchErrors: Array<{ symbol: string; error: string }>;
  rejectedHtf: number;
  rejectedAdx: number;
  rejectedVolumeVwap: number;
  rejectedConfluence: number;
  rejectedRr: number;
  rejectedCooldown: number;
  rejectedMaxActiveCap: number;
  rejectedRrCooldownCap: number;
  rejectedConflictSkipped?: number;
  rejectedMutexLock?: number;
  passedCandidates: number;
  totalSignalsEmitted: number;
  cumulativeSignalsEmitted: number;
  topNearMisses: NearMissSummary[];
  discovery: {
    mode: 'ALL' | 'CUSTOM';
    source: string;
    pairCount: number;
    totalEligible: number;
    minVolumeUsd: number;
    lastRefreshedAt: number | null;
    error: string | null;
  };
  quantEngine: {
    mode: string;
    pythonUrl: string;
    lastPythonOk: boolean;
    lastPythonError: string | null;
    lastLatencyMs: number | null;
  };
  telegramStatus: {
    configured: boolean;
    tokenPresent: boolean;
    chatIdPresent: boolean;
    adminChatIdPresent: boolean;
    lastSuccessAt: number | null;
    lastAttemptAt: number | null;
    lastStatusCode: number | null;
    lastMessageId: number | null;
    lastError: string | null;
  };
}

interface ScannerStatusResponse {
  ok: boolean;
  running: boolean;
  scanInFlight: boolean;
  uptimeMs: number;
  uptimeLabel: string;
  config: {
    scanSymbolsMode?: 'ALL' | 'CUSTOM';
    symbols?: string[];
    entryTimeframe: '5m' | '15m';
    scanIntervalMs: number;
    coinCooldownHours: number;
    maxActiveSignals: number;
    minConfluenceScore: number;
    minRiskReward: number;
    minAdx: number;
    volumeSpikeMultiplier?: number;
    htfAlignmentMode?: 'STRICT' | 'SOFT';
    heartbeatIntervalHours: number;
    roundTripFeePct: number;
  };
  stats: {
    scanCycles: number;
    totalPairsScanned: number;
    totalSignalsGenerated: number;
    errorCount: number;
    lastScanAt: number | null;
    lastScanDurationMs: number | null;
    lastHeartbeatAt: number | null;
    lastErrorMessage: string | null;
    activeSignalsCount: number;
    atRiskSignalsCount?: number;
    closedTradesCount: number;
    activeCooldownsCount: number;
  };
  diagnostics?: ScanFunnelDiagnostics;
  activeCooldowns: CooldownItem[];
  exchangeHealth: {
    totalRequests: number;
    rateLimitedCount: number;
    retryCount: number;
    errorCount: number;
    lastProvider: string;
  };
  verdicts: CoinScanVerdict[];
  firestoreConnected: boolean;
  telegramConfigured: boolean;
}

interface ForwardTradeItem {
  id: string;
  symbol: string;
  pair: string;
  direction: 'LONG' | 'SHORT';
  timeframe: '5m' | '15m';
  confluenceScore: number;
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
  status: 'ACTIVE' | 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT';
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  slHit: boolean;
  lastPrice: number;
  feePct: number;
  netPnlPct: number;
  netPnlUsd: number;
  openedAt: number;
  closedAt: number | null;
}

interface IndicatorPerfRow {
  indicator: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgNetPnlPct: number;
  profitFactor: number;
  totalNetPnlUsd: number;
}

interface StrategyPillarRow {
  pillar: string;
  avgScore: number;
  winRatePct: number;
  trades: number;
}

interface ForwardTestPerfResponse {
  ok: boolean;
  mode: string;
  roundTripFeePct: number;
  totalClosed: number;
  wins: number;
  losses: number;
  activeCount: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  realizedNetPnlPct: number;
  realizedNetPnlUsd: number;
  unrealizedNetPnlPct: number;
  unrealizedNetPnlUsd: number;
  activeTrades: ForwardTradeItem[];
  closedTrades: ForwardTradeItem[];
  indicatorBreakdown: IndicatorPerfRow[];
  strategyBreakdown: StrategyPillarRow[];
}

interface TelegramTestResponse {
  ok: boolean;
  tokenPresent: boolean;
  chatIdPresent: boolean;
  adminChatIdPresent: boolean;
  botInfo?: { ok?: boolean; result?: { username?: string }; description?: string } | null;
  chatDelivery?: { ok?: boolean; result?: { message_id?: number }; description?: string; skipped?: boolean } | null;
  adminDelivery?: { ok?: boolean; description?: string; skipped?: boolean } | null;
  error?: string | null;
}

function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '--';
  if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(3);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

export const ForwardTestDashboard: React.FC = () => {
  const {
    forwardStatus: rawForwardStatus,
    forwardDiagnostics: rawForwardDiagnostics,
    forwardPerformance: rawForwardPerformance,
    forwardLoading: loading,
    refreshForwardTest: loadAll
  } = useAppData();
  const scannerStatus = rawForwardStatus as ScannerStatusResponse | null;
  const diagnostics = rawForwardDiagnostics as ScanFunnelDiagnostics | null;
  const performance = rawForwardPerformance as ForwardTestPerfResponse | null;
  const [scanningNow, setScanningNow] = useState(false);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [telegramTestResult, setTelegramTestResult] = useState<TelegramTestResponse | null>(null);
  const [manualScanNotice, setManualScanNotice] = useState<string | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [tradeTab, setTradeTab] = useState<'active' | 'closed'>('active');
  const [breakdownTab, setBreakdownTab] = useState<'pillars' | 'indicators'>('pillars');
  const [savingConfig, setSavingConfig] = useState(false);
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  // Editable config fields
  const [cfgUniverseMode, setCfgUniverseMode] = useState<'ALL' | 'CUSTOM'>('ALL');
  const [cfgCustomSymbols, setCfgCustomSymbols] = useState('BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT');
  const [cfgTf, setCfgTf] = useState<'5m' | '15m'>('15m');
  const [cfgHtfMode, setCfgHtfMode] = useState<'SOFT' | 'STRICT'>('STRICT');
  const [cfgIntervalSec, setCfgIntervalSec] = useState(60);
  const [cfgCooldownHours, setCfgCooldownHours] = useState(0);
  const [cfgMaxActive, setCfgMaxActive] = useState(MAX_ACTIVE_TRADES);
  const [cfgMinScore, setCfgMinScore] = useState(80);
  const [cfgMinAdx, setCfgMinAdx] = useState(25);
  const [cfgVolMult, setCfgVolMult] = useState(1.1);
  const [cfgMinRr, setCfgMinRr] = useState(2.0);
  const [configHydrated, setConfigHydrated] = useState(false);

  useEffect(() => {
    if (!configHydrated && scannerStatus?.config) {
      setCfgUniverseMode(scannerStatus.config.scanSymbolsMode === 'CUSTOM' ? 'CUSTOM' : 'ALL');
      if (
        Array.isArray(scannerStatus.config.symbols) &&
        scannerStatus.config.symbols.length > 0 &&
        scannerStatus.config.scanSymbolsMode === 'CUSTOM'
      ) {
        setCfgCustomSymbols(scannerStatus.config.symbols.join(','));
      }
      setCfgTf(scannerStatus.config.entryTimeframe || '15m');
      setCfgHtfMode(scannerStatus.config.htfAlignmentMode === 'SOFT' ? 'SOFT' : 'STRICT');
      setCfgIntervalSec(Math.round((scannerStatus.config.scanIntervalMs || 60_000) / 1000));
      setCfgCooldownHours(scannerStatus.config.coinCooldownHours ?? 0);
      setCfgMaxActive(scannerStatus.config.maxActiveSignals ?? MAX_ACTIVE_TRADES);
      setCfgMinScore(scannerStatus.config.minConfluenceScore ?? 80);
      setCfgMinAdx(scannerStatus.config.minAdx ?? 25);
      setCfgVolMult(scannerStatus.config.volumeSpikeMultiplier ?? 1.1);
      setCfgMinRr(scannerStatus.config.minRiskReward ?? 2.0);
      setConfigHydrated(true);
    }
  }, [configHydrated, scannerStatus]);

  const handleScanNow = async () => {
    setScanningNow(true);
    setManualScanNotice('Running live multi-exchange scan across liquid perpetuals...');
    try {
      const res = await fetch('/api/scanner/run-now', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.diagnostics) {
        const d = data.diagnostics as ScanFunnelDiagnostics;
        setManualScanNotice(
          `Cycle #${d.cycleNumber} done in ${((d.durationMs || 0) / 1000).toFixed(1)}s: ` +
            `${d.pairsFetchedOk}/${d.totalPairsLoaded} fetched, ${d.totalSignalsEmitted} emitted ` +
            `(Rej: HTF=${d.rejectedHtf}, ADX=${d.rejectedAdx}, Vol=${d.rejectedVolumeVwap}, Score=${d.rejectedConfluence}, RR/CD=${d.rejectedRrCooldownCap})`
        );
      } else {
        setManualScanNotice(data?.error || 'Scan trigger failed');
      }
      await loadAll();
    } finally {
      setScanningNow(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTelegram(true);
    try {
      const res = await fetch('/api/telegram/test', { method: 'POST' });
      const data = (await res.json()) as TelegramTestResponse;
      setTelegramTestResult(data);
      await loadAll();
    } catch (err: any) {
      setTelegramTestResult({
        ok: false,
        tokenPresent: false,
        chatIdPresent: false,
        adminChatIdPresent: false,
        error: err?.message || 'Network error calling /api/telegram/test'
      });
    } finally {
      setTestingTelegram(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      const res = await fetch('/api/scanner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scanSymbolsMode: cfgUniverseMode,
          customSymbols: cfgUniverseMode === 'CUSTOM' ? cfgCustomSymbols : undefined,
          entryTimeframe: cfgTf,
          htfAlignmentMode: cfgHtfMode,
          scanIntervalMs: cfgIntervalSec * 1000,
          coinCooldownHours: cfgCooldownHours,
          maxActiveSignals: cfgMaxActive,
          minConfluenceScore: cfgMinScore,
          minAdx: cfgMinAdx,
          volumeSpikeMultiplier: cfgVolMult,
          minRiskReward: cfgMinRr
        })
      });
      if (res.ok) {
        setConfigMsg('Scanner parameters saved & persisted');
        await loadAll();
      } else {
        const err = await res.json().catch(() => null);
        setConfigMsg(err?.error || 'Failed updating settings');
      }
    } finally {
      setSavingConfig(false);
      setTimeout(() => setConfigMsg(null), 4000);
    }
  };

  const handleCloseTrade = async (tradeId: string) => {
    setClosingTradeId(tradeId);
    try {
      const res = await fetch('/api/forward-test/close-trade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId })
      });
      if (res.ok) {
        await loadAll();
      }
    } finally {
      setClosingTradeId(null);
    }
  };

  if (loading && !scannerStatus && !performance) {
    return (
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-6 text-center">
        <RefreshCw className="w-5 h-5 animate-spin text-blue-400 mx-auto mb-2" />
        <p className="text-xs text-slate-400">Initializing 24/7 Forward-Test & Scanner Telemetry...</p>
      </div>
    );
  }

  const stats = scannerStatus?.stats;
  const activeTrades = performance?.activeTrades || [];
  const closedTrades = performance?.closedTrades || [];
  const verdicts = scannerStatus?.verdicts || [];
  const atRiskCount = stats?.atRiskSignalsCount ?? activeTrades.filter((t) => !t.tp1Hit).length;
  const maxActiveCfg = scannerStatus?.config?.maxActiveSignals ?? MAX_ACTIVE_TRADES;
  const minAdxCfg = scannerStatus?.config?.minAdx ?? 25;
  const minScoreCfg = scannerStatus?.config?.minConfluenceScore ?? 80;
  const minRrCfg = scannerStatus?.config?.minRiskReward ?? 2.0;
  const htfModeCfg = scannerStatus?.config?.htfAlignmentMode || 'STRICT';

  const totalClosed = performance?.totalClosed ?? 0;
  const winRatePct = performance?.winRatePct ?? 0;
  const profitFactor = performance?.profitFactor ?? 0;
  const maxDrawdownPct = performance?.maxDrawdownPct ?? 0;
  const realizedNetPct = performance?.realizedNetPnlPct ?? 0;
  const realizedNetUsd = performance?.realizedNetPnlUsd ?? 0;
  const unrealizedNetPct = performance?.unrealizedNetPnlPct ?? 0;

  return (
    <div className="space-y-4">
      {/* 1. 24/7 Engine Health & Quick Controls */}
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-400 shrink-0" />
              <h2 className="text-sm font-extrabold text-white tracking-tight">
                24/7 Multi-Confluence Engine
              </h2>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
              {scannerStatus?.running ? 'RUNNING' : 'STANDBY'} · Uptime {scannerStatus?.uptimeLabel || '0s'} ·{' '}
              {scannerStatus?.config?.entryTimeframe || '15m'} ({htfModeCfg} HTF)
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className="min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-slate-300 hover:text-white flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer shrink-0"
            title="Scanner Strategy Parameters"
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Config</span>
          </button>
        </div>

        {/* Action Row: Force Scan Now & Test Telegram */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleScanNow}
            disabled={scanningNow || scannerStatus?.scanInFlight}
            className="min-h-[44px] px-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25 flex items-center justify-center gap-1.5 text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanningNow || scannerStatus?.scanInFlight ? 'animate-spin' : ''}`} />
            <span>{scanningNow || scannerStatus?.scanInFlight ? 'Scanning...' : 'Force Scan Now'}</span>
          </button>

          <button
            type="button"
            onClick={handleTestTelegram}
            disabled={testingTelegram}
            className="min-h-[44px] px-3 rounded-xl bg-blue-500/15 border border-blue-500/35 text-blue-300 hover:bg-blue-500/25 flex items-center justify-center gap-1.5 text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <Send className={`w-3.5 h-3.5 ${testingTelegram ? 'animate-pulse' : ''}`} />
            <span>{testingTelegram ? 'Testing...' : 'Test Telegram'}</span>
          </button>
        </div>

        {manualScanNotice && (
          <div className="bg-[#0B0E14] border border-emerald-500/30 rounded-xl px-3 py-2 text-[11px] font-mono text-emerald-300">
            {manualScanNotice}
          </div>
        )}

        {telegramTestResult && (
          <div
            className={`bg-[#0B0E14] border rounded-xl px-3 py-2 text-[11px] space-y-1 ${
              telegramTestResult.ok ? 'border-emerald-500/40 text-emerald-300' : 'border-rose-500/40 text-rose-300'
            }`}
          >
            <div className="font-bold flex items-center justify-between gap-2">
              <span>
                {telegramTestResult.ok
                  ? `Telegram Verified (@${telegramTestResult.botInfo?.result?.username || 'bot'})`
                  : 'Telegram Check Failed'}
              </span>
              <button
                type="button"
                onClick={() => setTelegramTestResult(null)}
                className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            <div className="font-mono text-[10px] text-slate-300">
              Token: {telegramTestResult.tokenPresent ? 'OK' : 'MISSING'} · ChatID:{' '}
              {telegramTestResult.chatIdPresent ? 'OK' : 'MISSING'} · AdminID:{' '}
              {telegramTestResult.adminChatIdPresent ? 'OK' : 'OPTIONAL'}
            </div>
            {telegramTestResult.chatDelivery?.result?.message_id && (
              <div className="font-mono text-[10px] text-emerald-400">
                Delivered test message #{telegramTestResult.chatDelivery.result.message_id}
              </div>
            )}
            {telegramTestResult.error && (
              <div className="font-mono text-[10px] text-rose-300">Error: {telegramTestResult.error}</div>
            )}
          </div>
        )}

        {/* Telemetry Strip */}
        <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 text-center">
          <div>
            <div className="text-[10px] text-slate-400">Scanned</div>
            <div className="text-xs font-bold font-mono tabular-nums text-white mt-0.5">
              {(stats?.totalPairsScanned ?? 0).toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">Signals</div>
            <div className="text-xs font-bold font-mono tabular-nums text-emerald-400 mt-0.5">
              {stats?.totalSignalsGenerated ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">Cooldowns</div>
            <div className="text-xs font-bold font-mono tabular-nums text-amber-300 mt-0.5">
              {stats?.activeCooldownsCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">Errors</div>
            <div
              className={`text-xs font-bold font-mono tabular-nums mt-0.5 ${
                (stats?.errorCount ?? 0) > 0 ? 'text-rose-400' : 'text-slate-300'
              }`}
            >
              {stats?.errorCount ?? 0}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 pt-1">
          <span>
            Feed: {scannerStatus?.exchangeHealth?.lastProvider || 'binance-futures'} · Rate limits:{' '}
            {scannerStatus?.exchangeHealth?.rateLimitedCount ?? 0}
          </span>
          <span>
            {scannerStatus?.firestoreConnected ? 'Firestore Synced' : 'Local JSON Backup'} ·{' '}
            {scannerStatus?.telegramConfigured ? 'Telegram Connected' : 'Telegram Key Pending'}
          </span>
        </div>

        {showConfig && (
          <form onSubmit={handleSaveConfig} className="pt-3 border-t border-slate-800 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[10px] text-slate-300 block">
                Universe Mode
                <select
                  value={cfgUniverseMode}
                  onChange={(e) => setCfgUniverseMode(e.target.value === 'CUSTOM' ? 'CUSTOM' : 'ALL')}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
                >
                  <option value="ALL">ALL Liquid Perps (&ge;$15M)</option>
                  <option value="CUSTOM">Custom Symbol List</option>
                </select>
              </label>

              <label className="text-[10px] text-slate-300 block">
                HTF Alignment
                <select
                  value={cfgHtfMode}
                  onChange={(e) => setCfgHtfMode(e.target.value === 'STRICT' ? 'STRICT' : 'SOFT')}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
                >
                  <option value="SOFT">SOFT (Reversal Allowed)</option>
                  <option value="STRICT">STRICT (1H == 4H)</option>
                </select>
              </label>
            </div>

            {cfgUniverseMode === 'CUSTOM' && (
              <label className="text-[10px] text-slate-300 block">
                Custom Symbols (comma-separated)
                <input
                  type="text"
                  value={cfgCustomSymbols}
                  onChange={(e) => setCfgCustomSymbols(e.target.value)}
                  placeholder="BTCUSDT,ETHUSDT,SOLUSDT"
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>
            )}

            <div className="grid grid-cols-4 gap-2">
              <label className="text-[10px] text-slate-300 block">
                Entry TF
                <select
                  value={cfgTf}
                  onChange={(e) => setCfgTf(e.target.value === '5m' ? '5m' : '15m')}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
                >
                  <option value="15m">15m</option>
                  <option value="5m">5m</option>
                </select>
              </label>

              <label className="text-[10px] text-slate-300 block">
                Min Score
                <input
                  type="number"
                  min={40}
                  max={99}
                  value={cfgMinScore}
                  onChange={(e) => setCfgMinScore(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Min ADX
                <input
                  type="number"
                  min={8}
                  max={45}
                  value={cfgMinAdx}
                  onChange={(e) => setCfgMinAdx(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Vol Mult
                <input
                  type="number"
                  step="0.05"
                  min={0.5}
                  max={5}
                  value={cfgVolMult}
                  onChange={(e) => setCfgVolMult(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Min RR
                <input
                  type="number"
                  step="0.1"
                  min={1.1}
                  max={6}
                  value={cfgMinRr}
                  onChange={(e) => setCfgMinRr(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Cooldown(h)
                <input
                  type="number"
                  min={0}
                  max={48}
                  value={cfgCooldownHours}
                  onChange={(e) => setCfgCooldownHours(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Max Active (0 = Unlimited)
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={cfgMaxActive}
                  onChange={(e) => setCfgMaxActive(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Cycle (sec)
                <input
                  type="number"
                  min={15}
                  max={3600}
                  value={cfgIntervalSec}
                  onChange={(e) => setCfgIntervalSec(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[10px] text-emerald-400">
                {configMsg || 'Saved persistently across restarts'}
              </span>
              <button
                type="submit"
                disabled={savingConfig}
                className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {savingConfig ? 'Saving...' : 'Apply & Persist'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 2. Real-Time Scan Funnel & Rejection Diagnostics */}
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Filter className="w-4 h-4 text-amber-400" />
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
              Scan Funnel Diagnostics
            </h3>
          </div>
          <span className="text-[10px] font-mono tabular-nums text-slate-400">
            {diagnostics?.cycleNumber ? `Cycle #${diagnostics.cycleNumber}` : 'Awaiting Cycle'} ·{' '}
            {diagnostics?.durationMs ? `${(diagnostics.durationMs / 1000).toFixed(1)}s` : '--'}
          </span>
        </div>

        {/* Universe & Fetch Health */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-2">
            <div className="text-[10px] text-slate-400">Pairs Loaded</div>
            <div className="text-sm font-extrabold font-mono tabular-nums text-white mt-0.5">
              {diagnostics?.totalPairsLoaded ?? 0}
            </div>
            <div className="text-[9px] font-mono text-slate-500 truncate">
              {diagnostics?.discovery?.source || 'binance'} ({diagnostics?.discovery?.mode || 'ALL'})
            </div>
          </div>
          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-2">
            <div className="text-[10px] text-slate-400">Fetched OK</div>
            <div className="text-sm font-extrabold font-mono tabular-nums text-emerald-400 mt-0.5">
              {diagnostics?.pairsFetchedOk ?? 0}
            </div>
            <div className="text-[9px] font-mono text-slate-500">Multi-TF Klines</div>
          </div>
          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-2">
            <div className="text-[10px] text-slate-400">Fetch Failed</div>
            <div
              className={`text-sm font-extrabold font-mono tabular-nums mt-0.5 ${
                (diagnostics?.pairsFetchFailed ?? 0) > 0 ? 'text-rose-400' : 'text-slate-300'
              }`}
            >
              {diagnostics?.pairsFetchFailed ?? 0}
            </div>
            <div className="text-[9px] font-mono text-slate-500">Exchange Errors</div>
          </div>
        </div>

        {/* Stage-by-Stage Rejection Funnel */}
        <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums">
          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-slate-400">HTF Block</span>
            <span className="text-slate-200 font-bold">{diagnostics?.rejectedHtf ?? 0}</span>
          </div>
          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-slate-400">ADX&lt;{minAdxCfg}</span>
            <span className="text-slate-200 font-bold">{diagnostics?.rejectedAdx ?? 0}</span>
          </div>
          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-slate-400">Vol/VWAP</span>
            <span className="text-slate-200 font-bold">{diagnostics?.rejectedVolumeVwap ?? 0}</span>
          </div>
          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-slate-400">Score&lt;{minScoreCfg}</span>
            <span className="text-amber-300 font-bold">{diagnostics?.rejectedConfluence ?? 0}</span>
          </div>
          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-slate-400">RR/Cooldown</span>
            <span className="text-slate-200 font-bold">
              {(diagnostics?.rejectedRr ?? 0) + (diagnostics?.rejectedCooldown ?? 0)}
            </span>
          </div>
          <div className="bg-[#0B0E14] border border-amber-500/25 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-amber-300/90">Conflict Skip</span>
            <span className="text-amber-300 font-bold">{diagnostics?.rejectedConflictSkipped ?? 0}</span>
          </div>
          <div className="bg-[#0B0E14] border border-rose-500/25 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-rose-300/90">Mutex Lock</span>
            <span className="text-rose-300 font-bold">{diagnostics?.rejectedMutexLock ?? 0}</span>
          </div>
          <div className="bg-[#0B0E14] border border-emerald-500/30 rounded-lg px-2.5 py-1.5 flex items-center justify-between col-span-3">
            <span className="text-emerald-400 font-bold">Emitted Signals (Telegram + Supabase)</span>
            <span className="text-emerald-400 font-extrabold">
              {diagnostics?.totalSignalsEmitted ?? 0}
              {(diagnostics?.passedCandidates ?? 0) > (diagnostics?.totalSignalsEmitted ?? 0)
                ? ` / ${diagnostics?.passedCandidates}`
                : ''}
            </span>
          </div>
        </div>

        {/* Capacity-Full Explanation Banner */}
        {diagnostics && maxActiveCfg > 0 && diagnostics.rejectedMaxActiveCap > 0 && diagnostics.totalSignalsEmitted === 0 && (
          <div className="bg-amber-500/10 border border-amber-500/35 rounded-xl px-3 py-2 text-[11px] text-amber-200">
            <span className="font-bold">{diagnostics.rejectedMaxActiveCap} qualified setups held</span> —{' '}
            {atRiskCount}/{maxActiveCfg} slots are open. Close open trades at +5.5% Net TP / -8.0% Net SL or set <span className="font-mono">Max Active = 0 (Unlimited)</span> in Config.
          </div>
        )}

        {/* Fetch Error Sample (if any) */}
        {diagnostics && diagnostics.fetchErrors.length > 0 && (
          <div className="bg-rose-950/20 border border-rose-500/30 rounded-xl p-2.5 space-y-1">
            <div className="text-[10px] font-bold text-rose-300 uppercase">Latest Fetch Errors</div>
            {diagnostics.fetchErrors.slice(0, 3).map((fe, idx) => (
              <div key={`${fe.symbol}-${idx}`} className="text-[10px] font-mono text-rose-200/90 truncate">
                {fe.symbol}: {fe.error}
              </div>
            ))}
          </div>
        )}

        {/* Top 5 Closest Near-Misses */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Top 5 Closest Near-Misses (Threshold: {minScoreCfg})
            </span>
            <span className="text-[10px] font-mono text-slate-500">
              Classic Scanner (+5.5% Net TP / -8.0% Net SL)
            </span>
          </div>

          {!diagnostics || diagnostics.topNearMisses.length === 0 ? (
            <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-2.5 text-[11px] text-slate-400 text-center">
              No near-miss telemetry recorded yet — tap Force Scan Now or wait for cycle completion.
            </div>
          ) : (
            diagnostics.topNearMisses.map((nm) => (
              <div
                key={`${nm.symbol}-${nm.direction || 'N'}`}
                className="bg-[#0B0E14] border border-slate-800/80 rounded-xl px-3 py-2 space-y-1"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-extrabold text-white">{nm.pair}</span>
                    <span
                      className={`text-[10px] font-bold ${
                        nm.direction === 'LONG'
                          ? 'text-emerald-400'
                          : nm.direction === 'SHORT'
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {nm.direction || 'NEUTRAL'}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      1H:{nm.htf1hBias.slice(0, 4)} / 4H:{nm.htf4hBias.slice(0, 4)}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums font-bold text-amber-300 shrink-0">
                    {nm.confluenceScore}/{nm.minConfluenceScore}
                  </span>
                </div>
                <div className="text-[10px] font-mono tabular-nums text-slate-400 flex items-center justify-between gap-2">
                  <span>
                    ADX {nm.adx14.toFixed(1)} · Vol {nm.volumeRatio.toFixed(2)}x · RR 1:{nm.rrRatio.toFixed(2)}
                  </span>
                  <span className="text-rose-300 truncate max-w-[180px]">
                    {nm.missingCriteria[0] || nm.blockReasons[0] || `-${nm.missingScore} pts`}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Telegram Status Footer */}
        <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[10px] font-mono">
          <span className="text-slate-400">
            Telegram:{' '}
            <span className={diagnostics?.telegramStatus?.configured ? 'text-emerald-400' : 'text-amber-300'}>
              {diagnostics?.telegramStatus?.configured ? 'Configured' : 'Missing Env'}
            </span>
            {diagnostics?.telegramStatus?.lastSuccessAt
              ? ` · Last OK ${new Date(diagnostics.telegramStatus.lastSuccessAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit'
                })}`
              : ''}
          </span>
          {diagnostics?.telegramStatus?.lastError && (
            <span className="text-rose-400 truncate max-w-[170px]">{diagnostics.telegramStatus.lastError}</span>
          )}
        </div>
      </div>

      {/* 3. Forward-Test Live Performance KPIs */}
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
              Paper Forward-Test Metrics
            </h3>
            <p className="text-[10px] text-slate-400 mt-0.5">
              $100 notional/trade · Net after {performance?.roundTripFeePct ?? 0.1}% round-trip fee
            </p>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-blue-400 font-bold">
            {activeTrades.length} Open ({formatActiveCapLabel(maxActiveCfg)})
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-3">
            <div className="text-[10px] text-slate-400">Win Rate</div>
            <div className="text-lg font-extrabold font-mono tabular-nums text-white mt-0.5">
              {winRatePct.toFixed(1)}%
            </div>
            <div className="text-[10px] font-mono tabular-nums text-slate-400">
              {performance?.wins ?? 0}W / {performance?.losses ?? 0}L ({totalClosed} closed)
            </div>
          </div>

          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-3">
            <div className="text-[10px] text-slate-400">Profit Factor</div>
            <div
              className={`text-lg font-extrabold font-mono tabular-nums mt-0.5 ${
                profitFactor >= 1.5
                  ? 'text-emerald-400'
                  : profitFactor >= 1.0
                  ? 'text-amber-300'
                  : 'text-slate-200'
              }`}
            >
              {profitFactor.toFixed(2)}
            </div>
            <div className="text-[10px] text-slate-400">Gross Win / Gross Loss</div>
          </div>

          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-3">
            <div className="text-[10px] text-slate-400">Max Drawdown</div>
            <div className="text-lg font-extrabold font-mono tabular-nums text-rose-400 mt-0.5">
              -{maxDrawdownPct.toFixed(2)}%
            </div>
            <div className="text-[10px] text-slate-400">Peak-to-trough closed</div>
          </div>

          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-xl p-3">
            <div className="text-[10px] text-slate-400">Realized Net PnL</div>
            <div
              className={`text-lg font-extrabold font-mono tabular-nums mt-0.5 ${
                realizedNetPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {realizedNetPct >= 0 ? '+' : ''}
              {realizedNetPct.toFixed(2)}%
            </div>
            <div className="text-[10px] font-mono tabular-nums text-slate-400">
              {realizedNetUsd >= 0 ? '+' : ''}${realizedNetUsd.toFixed(2)} · Open{' '}
              {unrealizedNetPct >= 0 ? '+' : ''}
              {unrealizedNetPct.toFixed(2)}%
            </div>
          </div>
        </div>
      </div>

      {/* 4. Active & Closed Paper-Trade Tracker */}
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
            Forward-Test Positions
          </h3>
          <div className="flex bg-[#0B0E14] border border-slate-800 rounded-xl p-0.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setTradeTab('active')}
              className={`px-3 py-1 rounded-lg cursor-pointer ${
                tradeTab === 'active' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Active ({activeTrades.length})
            </button>
            <button
              type="button"
              onClick={() => setTradeTab('closed')}
              className={`px-3 py-1 rounded-lg cursor-pointer ${
                tradeTab === 'closed' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Closed ({closedTrades.length})
            </button>
          </div>
        </div>

        {(tradeTab === 'active' ? activeTrades : closedTrades).length === 0 ? (
          <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-4 text-center">
            <p className="text-xs text-slate-300 font-semibold">
              {tradeTab === 'active'
                ? 'No active forward-test setups right now'
                : 'No closed forward-test trades recorded yet'}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Emits when {htfModeCfg} HTF passes, ADX ≥ {minAdxCfg}, Score ≥ {minScoreCfg}, and RR ≥ 1:{minRrCfg}.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {(tradeTab === 'active' ? activeTrades : closedTrades).slice(0, 12).map((t) => {
              const isLong = t.direction === 'LONG';
              const isProfit = t.netPnlPct >= 0;
              return (
                <div key={t.id} className="bg-[#0B0E14] border border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-extrabold text-white">{t.pair}</span>
                        <span
                          className={`text-[11px] font-bold ${
                            isLong ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.direction}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {t.timeframe} · Score {t.confluenceScore} · RR 1:{t.rrRatio.toFixed(2)}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 truncate mt-0.5">{t.reasoning}</div>
                    </div>

                    <div className="text-right shrink-0 flex items-center gap-2">
                      <div>
                        <div
                          className={`text-xs font-extrabold font-mono tabular-nums ${
                            isProfit ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {isProfit ? '+' : ''}
                          {t.netPnlPct.toFixed(2)}%
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">{t.status}</div>
                      </div>
                      {tradeTab === 'active' && (
                        <button
                          type="button"
                          onClick={() => handleCloseTrade(t.id)}
                          disabled={closingTradeId === t.id}
                          className="min-h-[32px] px-2 rounded-lg bg-slate-900 border border-slate-700 text-[10px] font-bold text-slate-300 hover:text-white hover:border-rose-500/50 cursor-pointer disabled:opacity-50"
                          title="Close & Archive Forward-Test Trade"
                        >
                          {closingTradeId === t.id ? '...' : 'Close'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums pt-1.5 border-t border-slate-800/70">
                    <div>
                      <span className="text-slate-500 block">Entry</span>
                      <span className="text-slate-200">${fmtPrice(t.entryPrice)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">SL (-8% Net)</span>
                      <span className="text-rose-400">${fmtPrice(t.stopLoss)}</span>
                    </div>
                    <div>
                      <span className={t.tp1Hit ? 'text-emerald-400 block font-bold' : 'text-slate-500 block'}>
                        TP (+5.5% Net){t.tp1Hit ? ' ✓' : ''}
                      </span>
                      <span className="text-emerald-300">${fmtPrice(t.tp1)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. Breakdown by Indicator & Strategy Pillar */}
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-blue-400" />
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
              Strategy & Indicator Breakdown
            </h3>
          </div>
          <div className="flex bg-[#0B0E14] border border-slate-800 rounded-xl p-0.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setBreakdownTab('pillars')}
              className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                breakdownTab === 'pillars' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Pillars
            </button>
            <button
              type="button"
              onClick={() => setBreakdownTab('indicators')}
              className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                breakdownTab === 'indicators' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Indicators
            </button>
          </div>
        </div>

        {breakdownTab === 'pillars' ? (
          <div className="space-y-2">
            {(performance?.strategyBreakdown || []).map((row) => (
              <div
                key={row.pillar}
                className="flex items-center justify-between bg-[#0B0E14] border border-slate-800/80 rounded-xl px-3 py-2 text-xs"
              >
                <div className="min-w-0 pr-2">
                  <div className="font-semibold text-slate-200 truncate">{row.pillar}</div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {row.trades} closed trades · Avg Pillar Score {row.avgScore}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums shrink-0">
                  <span className={row.winRatePct >= 50 ? 'text-emerald-400 font-bold' : 'text-slate-300 font-bold'}>
                    {row.winRatePct.toFixed(1)}% WR
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (performance?.indicatorBreakdown || []).length === 0 ? (
          <div className="text-[11px] text-slate-400 bg-[#0B0E14] border border-slate-800/80 rounded-xl p-3 text-center">
            Indicator win-rate attribution populates as forward-test trades close at TP or SL.
          </div>
        ) : (
          <div className="space-y-2">
            {(performance?.indicatorBreakdown || []).slice(0, 12).map((row) => (
              <div
                key={row.indicator}
                className="flex items-center justify-between bg-[#0B0E14] border border-slate-800/80 rounded-xl px-3 py-2 text-xs"
              >
                <div className="min-w-0 pr-2">
                  <div className="font-semibold text-slate-200 truncate">{row.indicator}</div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {row.wins}W/{row.losses}L · PF {row.profitFactor.toFixed(2)}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums shrink-0">
                  <div className={row.avgNetPnlPct >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    {row.winRatePct.toFixed(1)}% WR
                  </div>
                  <div className="text-[10px] text-slate-400">
                    Avg {row.avgNetPnlPct >= 0 ? '+' : ''}
                    {row.avgNetPnlPct.toFixed(2)}%
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 6. Live 24/7 Confluence Scan Matrix */}
      <div className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
            Live Perpetual Scan Matrix ({verdicts.length})
          </h3>
          <span className="text-[10px] font-mono text-slate-400">
            {stats?.lastScanDurationMs ? `${(stats.lastScanDurationMs / 1000).toFixed(1)}s cycle` : 'Scanning...'}
          </span>
        </div>

        <div className="space-y-2">
          {verdicts.length === 0 ? (
            <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-4 text-center text-xs text-slate-400">
              First 24/7 scan cycle collecting 5M/15M/1H/4H klines...
            </div>
          ) : (
            verdicts.slice(0, 30).map((v) => {
              const isBull = v.htfBias === 'BULLISH';
              const isBear = v.htfBias === 'BEARISH';
              const lockLabel = v.lockBadge || (
                v.statusLabel.startsWith('BLOCKED:') ||
                v.statusLabel.startsWith('LOCKED:') ||
                v.statusLabel === 'CONFLICT_SKIPPED'
                  ? v.statusLabel
                  : null
              );
              const isConflictSkip = lockLabel === 'CONFLICT_SKIPPED';
              const isMutexLock = Boolean(lockLabel && !isConflictSkip);
              return (
                <div
                  key={v.symbol}
                  className={`bg-[#0B0E14] border rounded-xl p-3 space-y-1.5 ${
                    v.passed
                      ? 'border-emerald-500/45'
                      : isConflictSkip
                      ? 'border-amber-500/45'
                      : isMutexLock
                      ? 'border-rose-500/40'
                      : 'border-slate-800/90'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-extrabold text-white">{v.pair}</span>
                      <span className="text-xs font-mono tabular-nums text-slate-300">
                        ${fmtPrice(v.livePrice)}
                      </span>
                      <span
                        className={`text-[10px] font-mono font-bold ${
                          isBull ? 'text-emerald-400' : isBear ? 'text-rose-400' : 'text-slate-400'
                        }`}
                      >
                        1H:{v.htf1hBias.slice(0, 4)} · 4H:{v.htf4hBias.slice(0, 4)}
                      </span>
                    </div>

                    <span
                      className={`text-xs font-extrabold font-mono tabular-nums shrink-0 ${
                        v.confluenceScore >= minScoreCfg
                          ? 'text-emerald-400'
                          : v.confluenceScore >= minScoreCfg - 12
                          ? 'text-amber-300'
                          : 'text-slate-400'
                      }`}
                    >
                      {v.confluenceScore}/100
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400">
                    <span className="truncate">
                      ADX {v.adx14.toFixed(1)} · RSI {v.rsi14.toFixed(0)} · Vol {v.volumeRatio.toFixed(2)}x · RR 1:{v.rrRatio.toFixed(2)}
                    </span>
                    <span
                      className={`shrink-0 font-bold flex items-center gap-1 ${
                        v.passed
                          ? 'text-emerald-400'
                          : isConflictSkip
                          ? 'text-amber-300'
                          : isMutexLock
                          ? 'text-rose-400'
                          : v.cooldownRemainingMs > 0
                          ? 'text-amber-300'
                          : v.adx14 < minAdxCfg
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {v.passed ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : lockLabel ? (
                        <ShieldAlert className="w-3 h-3" />
                      ) : v.cooldownRemainingMs > 0 ? (
                        <Clock className="w-3 h-3" />
                      ) : v.adx14 < minAdxCfg ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : isBull ? (
                        <TrendingUp className="w-3 h-3" />
                      ) : isBear ? (
                        <TrendingDown className="w-3 h-3" />
                      ) : (
                        <ShieldCheck className="w-3 h-3" />
                      )}
                      <span>{lockLabel || v.statusLabel}</span>
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
