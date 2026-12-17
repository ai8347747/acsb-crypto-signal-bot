import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  RefreshCw,
  Sliders,
  ShieldCheck,
  Clock,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Layers,
  CheckCircle2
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
  blockReasons: string[];
  evaluatedAt: number;
}

interface ScannerStatusResponse {
  ok: boolean;
  running: boolean;
  scanInFlight: boolean;
  uptimeMs: number;
  uptimeLabel: string;
  config: {
    entryTimeframe: '5m' | '15m';
    scanIntervalMs: number;
    coinCooldownHours: number;
    maxActiveSignals: number;
    minConfluenceScore: number;
    minRiskReward: number;
    minAdx: number;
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
    closedTradesCount: number;
    activeCooldownsCount: number;
  };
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

function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '--';
  if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(3);
  if (p >= 0.01) return p.toFixed(5);
  return p.toFixed(7);
}

export const ForwardTestDashboard: React.FC = () => {
  const [scannerStatus, setScannerStatus] = useState<ScannerStatusResponse | null>(null);
  const [performance, setPerformance] = useState<ForwardTestPerfResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanningNow, setScanningNow] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [tradeTab, setTradeTab] = useState<'active' | 'closed'>('active');
  const [breakdownTab, setBreakdownTab] = useState<'pillars' | 'indicators'>('pillars');
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  // Editable config fields
  const [cfgTf, setCfgTf] = useState<'5m' | '15m'>('15m');
  const [cfgIntervalSec, setCfgIntervalSec] = useState(60);
  const [cfgCooldownHours, setCfgCooldownHours] = useState(4);
  const [cfgMaxActive, setCfgMaxActive] = useState(5);
  const [cfgMinScore, setCfgMinScore] = useState(75);
  const [cfgMinRr, setCfgMinRr] = useState(2.0);
  const [configHydrated, setConfigHydrated] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [statusRes, perfRes] = await Promise.all([
        fetch('/api/scanner/status'),
        fetch('/api/forward-test/performance')
      ]);
      if (statusRes.ok) {
        const sJson = (await statusRes.json()) as ScannerStatusResponse;
        setScannerStatus(sJson);
        if (!configHydrated && sJson?.config) {
          setCfgTf(sJson.config.entryTimeframe);
          setCfgIntervalSec(Math.round((sJson.config.scanIntervalMs || 60_000) / 1000));
          setCfgCooldownHours(sJson.config.coinCooldownHours || 4);
          setCfgMaxActive(sJson.config.maxActiveSignals || 5);
          setCfgMinScore(sJson.config.minConfluenceScore || 75);
          setCfgMinRr(sJson.config.minRiskReward || 2.0);
          setConfigHydrated(true);
        }
      }
      if (perfRes.ok) {
        const pJson = (await perfRes.json()) as ForwardTestPerfResponse;
        setPerformance(pJson);
      }
    } finally {
      setLoading(false);
    }
  }, [configHydrated]);

  useEffect(() => {
    loadAll();
    const timer = setInterval(loadAll, 15_000);
    return () => clearInterval(timer);
  }, [loadAll]);

  const handleScanNow = async () => {
    setScanningNow(true);
    try {
      await fetch('/api/scanner/run-now', { method: 'POST' });
      await loadAll();
    } finally {
      setScanningNow(false);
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
          entryTimeframe: cfgTf,
          scanIntervalMs: cfgIntervalSec * 1000,
          coinCooldownHours: cfgCooldownHours,
          maxActiveSignals: cfgMaxActive,
          minConfluenceScore: cfgMinScore,
          minRiskReward: cfgMinRr
        })
      });
      if (res.ok) {
        setConfigMsg('Scanner parameters updated');
        await loadAll();
      } else {
        setConfigMsg('Failed updating settings');
      }
    } finally {
      setSavingConfig(false);
      setTimeout(() => setConfigMsg(null), 3500);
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
              {scannerStatus?.config?.entryTimeframe || '15m'} on 1H+4H
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              className="min-h-[40px] px-2.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-300 hover:text-white flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
              title="Scanner Strategy Parameters"
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Config</span>
            </button>

            <button
              type="button"
              onClick={handleScanNow}
              disabled={scanningNow || scannerStatus?.scanInFlight}
              className="min-h-[40px] px-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25 flex items-center gap-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanningNow || scannerStatus?.scanInFlight ? 'animate-spin' : ''}`} />
              <span>{scanningNow || scannerStatus?.scanInFlight ? 'Scanning' : 'Scan Now'}</span>
            </button>
          </div>
        </div>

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
            <div className="grid grid-cols-3 gap-2">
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
                Interval (sec)
                <input
                  type="number"
                  min={15}
                  max={3600}
                  value={cfgIntervalSec}
                  onChange={(e) => setCfgIntervalSec(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Cooldown (hrs)
                <input
                  type="number"
                  min={1}
                  max={48}
                  value={cfgCooldownHours}
                  onChange={(e) => setCfgCooldownHours(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Max Active
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={cfgMaxActive}
                  onChange={(e) => setCfgMaxActive(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Min Score
                <input
                  type="number"
                  min={50}
                  max={99}
                  value={cfgMinScore}
                  onChange={(e) => setCfgMinScore(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>

              <label className="text-[10px] text-slate-300 block">
                Min RR (1:X)
                <input
                  type="number"
                  step="0.1"
                  min={1.2}
                  max={6}
                  value={cfgMinRr}
                  onChange={(e) => setCfgMinRr(Number(e.target.value))}
                  className="mt-1 w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-emerald-400">{configMsg || 'ADX < 20 & HTF Conflict always blocked'}</span>
              <button
                type="submit"
                disabled={savingConfig}
                className="min-h-[38px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {savingConfig ? 'Saving...' : 'Apply Parameters'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 2. Forward-Test Live Performance KPIs */}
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
            {activeTrades.length}/{scannerStatus?.config?.maxActiveSignals ?? 5} Open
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

      {/* 3. Active & Closed Paper-Trade Tracker */}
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
              Emits strictly when 1H+4H align, ADX ≥ 20, Score ≥ {scannerStatus?.config?.minConfluenceScore ?? 75}, and RR ≥ 1:{scannerStatus?.config?.minRiskReward ?? 2.0}.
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

                    <div className="text-right shrink-0">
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
                  </div>

                  <div className="grid grid-cols-5 gap-1.5 text-[10px] font-mono tabular-nums pt-1.5 border-t border-slate-800/70">
                    <div>
                      <span className="text-slate-500 block">Entry</span>
                      <span className="text-slate-200">${fmtPrice(t.entryPrice)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">SL</span>
                      <span className="text-rose-400">${fmtPrice(t.stopLoss)}</span>
                    </div>
                    <div>
                      <span className={t.tp1Hit ? 'text-emerald-400 block font-bold' : 'text-slate-500 block'}>
                        TP1{t.tp1Hit ? ' ✓' : ''}
                      </span>
                      <span className="text-slate-200">${fmtPrice(t.tp1)}</span>
                    </div>
                    <div>
                      <span className={t.tp2Hit ? 'text-emerald-400 block font-bold' : 'text-slate-500 block'}>
                        TP2{t.tp2Hit ? ' ✓' : ''}
                      </span>
                      <span className="text-slate-200">${fmtPrice(t.tp2)}</span>
                    </div>
                    <div>
                      <span className={t.tp3Hit ? 'text-emerald-400 block font-bold' : 'text-slate-500 block'}>
                        TP3{t.tp3Hit ? ' ✓' : ''}
                      </span>
                      <span className="text-slate-200">${fmtPrice(t.tp3)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Breakdown by Indicator & Strategy Pillar */}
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

      {/* 5. Live 24/7 Confluence Scan Matrix */}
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
            verdicts.map((v) => {
              const isBull = v.htfBias === 'BULLISH';
              const isBear = v.htfBias === 'BEARISH';
              return (
                <div
                  key={v.symbol}
                  className={`bg-[#0B0E14] border rounded-xl p-3 space-y-1.5 ${
                    v.passed ? 'border-emerald-500/45' : 'border-slate-800/90'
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
                        v.confluenceScore >= 75
                          ? 'text-emerald-400'
                          : v.confluenceScore >= 60
                          ? 'text-amber-300'
                          : 'text-slate-400'
                      }`}
                    >
                      {v.confluenceScore}/100
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400">
                    <span>
                      ADX {v.adx14.toFixed(1)} · RSI {v.rsi14.toFixed(0)} · Vol {v.volumeRatio.toFixed(2)}x · RR 1:{v.rrRatio.toFixed(2)}
                    </span>
                    <span
                      className={`shrink-0 font-bold flex items-center gap-1 ${
                        v.passed
                          ? 'text-emerald-400'
                          : v.cooldownRemainingMs > 0
                          ? 'text-amber-300'
                          : v.adx14 < 20
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {v.passed ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : v.cooldownRemainingMs > 0 ? (
                        <Clock className="w-3 h-3" />
                      ) : v.adx14 < 20 ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : isBull ? (
                        <TrendingUp className="w-3 h-3" />
                      ) : isBear ? (
                        <TrendingDown className="w-3 h-3" />
                      ) : (
                        <ShieldCheck className="w-3 h-3" />
                      )}
                      <span>{v.statusLabel}</span>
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
