import React, { useState, useEffect } from 'react';
import { 
  Zap, Copy, Send, CheckCircle2, Search, 
  Radio, Check, ArrowRight, X, Radar, RefreshCw, PieChart, Clock, ShieldCheck, ShieldAlert, Award, Eye
} from 'lucide-react';
import { ScreenType, CryptoSignal } from '../types';
import { AcsbSignal, formatAcsbSignalExact } from '../data/scannerData';
import { useSignalSync, formatElapsedPeriod, SyncedSignalItem } from '../context/SignalSyncContext';
import { useAppData } from '../context/AppDataContext';
import { useTradingSettings, SupportedExchangeId } from '../context/TradingSettingsContext';

interface ScannerLockBlockItem {
  symbol: string;
  timeframe?: string;
  direction?: string;
  badge: string;
  reason?: string;
  blockedAt?: string;
}

interface SignalsProps {
  signals?: CryptoSignal[];
  setCurrentScreen: (screen: ScreenType) => void;
  setSelectedSignal?: (sig: CryptoSignal) => void;
  focusedSignalId?: string | null;
  onConsumeFocusedSignal?: () => void;
}

export const SignalsScreen: React.FC<SignalsProps> = ({
  setCurrentScreen,
  setSelectedSignal,
  focusedSignalId,
  onConsumeFocusedSignal
}) => {
  const {
    syncedSignals,
    isSyncingGitHub,
    gitHubSyncError,
    syncFromGitHub,
    telegramBotToken,
    connectedChannel,
    broadcastSignalToTelegram,
    getLivePrice,
    pollError,
    isConnected,
    isWebSocketActive,
    refetchNow,
    toAcsbSignalFormat
  } = useSignalSync();
  const { forwardStatus } = useAppData();
  const {
    selectedExchange,
    investPerTradeUsd,
    defaultLeverage,
    exchanges,
    activeExchangeInfo,
    executeSignalTrade
  } = useTradingSettings();
  const hasFeedError = Boolean(pollError && !isConnected && !isWebSocketActive);

  const [filter, setFilter] = useState<'All' | 'LONG' | 'SHORT'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [telegramModalSig, setTelegramModalSig] = useState<AcsbSignal | null>(null);
  const [telegramDispatching, setTelegramDispatching] = useState(false);
  const [telegramSuccess, setTelegramSuccess] = useState<string | null>(null);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [deepLinkDetailSig, setDeepLinkDetailSig] = useState<SyncedSignalItem | null>(null);
  const [stateLockBlocks, setStateLockBlocks] = useState<ScannerLockBlockItem[]>([]);
  const [tradeModalSig, setTradeModalSig] = useState<SyncedSignalItem | null>(null);
  const [tradeExchange, setTradeExchange] = useState<SupportedExchangeId>(selectedExchange);
  const [tradeMarginInput, setTradeMarginInput] = useState<string>(String(investPerTradeUsd));
  const [tradeLevInput, setTradeLevInput] = useState<number>(defaultLeverage);
  const [tradeSubmitting, setTradeSubmitting] = useState(false);
  const [tradeFeedback, setTradeFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const openTradeModal = (sig: SyncedSignalItem) => {
    setTradeModalSig(sig);
    setTradeExchange(selectedExchange);
    setTradeMarginInput(String(investPerTradeUsd));
    setTradeLevInput(defaultLeverage || sig.leverageNum || 10);
    setTradeFeedback(null);
    setTradeSubmitting(false);
  };

  const confirmLiveOrder = async () => {
    if (!tradeModalSig) return;
    const marginVal = Number(tradeMarginInput);
    if (!Number.isFinite(marginVal) || marginVal < 0.1 || marginVal > 100000) {
      setTradeFeedback({ ok: false, text: 'Enter a margin between $0.10 and $100,000.' });
      return;
    }
    setTradeSubmitting(true);
    setTradeFeedback(null);
    const tp1 = tradeModalSig.targets.find((t) => t.level === 1)?.price ?? null;
    const res = await executeSignalTrade({
      exchange: tradeExchange,
      symbol: tradeModalSig.symbol,
      direction: tradeModalSig.direction,
      marginUsd: marginVal,
      leverage: tradeLevInput,
      entryPrice: tradeModalSig.entryPrice,
      tpPrice: tp1,
      slPrice: tradeModalSig.stopLossPrice || null,
      signalId: tradeModalSig.id,
      signalLeverage: tradeModalSig.leverageNum || 5
    });
    setTradeSubmitting(false);
    if (res.ok && res.order) {
      setTradeFeedback({
        ok: !res.order.protectionWarning,
        text: res.order.protectionWarning
          ? `Order filled (#${res.order.exchangeOrderId || ''}), WARNING: ${res.order.protectionWarning}`
          : `Order submitted on ${res.order.exchangeName}${res.order.exchangeOrderId ? ` (#${res.order.exchangeOrderId})` : ''} · SL/TP confirmed.`
      });
    } else {
      setTradeFeedback({
        ok: false,
        text: res.error || 'Exchange rejected the order.'
      });
    }
  };

  // Handle deep-linked signal focus: reset filters, scroll into view, highlight, and open detail modal
  useEffect(() => {
    if (!focusedSignalId) return;
    const match = syncedSignals.find(s => s.id === focusedSignalId);
    if (!match) return;

    setFilter('All');
    setSearchQuery('');
    setHighlightedId(match.id);
    setDeepLinkDetailSig(match);

    const scrollTimer = window.setTimeout(() => {
      const el = document.querySelector(`[data-signal-id="${CSS.escape(match.id)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 120);

    const clearHighlightTimer = window.setTimeout(() => {
      setHighlightedId(prev => (prev === match.id ? null : prev));
    }, 4500);

    onConsumeFocusedSignal?.();
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearHighlightTimer);
    };
  }, [focusedSignalId, syncedSignals, onConsumeFocusedSignal]);

  // 1-second timer to keep live elapsed Period counters updating cleanly
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Poll /api/signals-state for latest same-pair mutual exclusion & CONFLICT_SKIPPED telemetry
  useEffect(() => {
    let active = true;
    const loadLockBlocks = async () => {
      try {
        const res = await fetch('/api/signals-state', { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (!active) return;
        const blocks = json?.lastScanSummary?.lockBlocks;
        if (Array.isArray(blocks)) {
          setStateLockBlocks(blocks.slice(0, 8));
        }
      } catch {
        // Non-fatal fallback
      }
    };
    void loadLockBlocks();
    const timer = window.setInterval(() => void loadLockBlocks(), 20_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const activeSyncedSignals: SyncedSignalItem[] = syncedSignals;

  const combinedLockBlocks: ScannerLockBlockItem[] = React.useMemo(() => {
    const map = new Map<string, ScannerLockBlockItem>();
    for (const blk of stateLockBlocks) {
      if (blk?.symbol && blk?.badge) {
        map.set(`${blk.symbol}:${blk.badge}`, blk);
      }
    }
    const verdicts = Array.isArray(forwardStatus?.verdicts) ? forwardStatus.verdicts : [];
    for (const v of verdicts) {
      const badge =
        v?.lockBadge ||
        (typeof v?.statusLabel === 'string' &&
        (v.statusLabel.startsWith('BLOCKED:') ||
          v.statusLabel.startsWith('LOCKED:') ||
          v.statusLabel === 'CONFLICT_SKIPPED')
          ? v.statusLabel
          : null);
      if (v?.symbol && badge) {
        map.set(`${v.symbol}:${badge}`, {
          symbol: String(v.symbol),
          timeframe: String(v.timeframe || '15m'),
          direction: v.direction || undefined,
          badge,
          reason: Array.isArray(v.blockReasons) ? v.blockReasons[0] : undefined
        });
      }
    }
    return Array.from(map.values()).slice(0, 6);
  }, [stateLockBlocks, forwardStatus]);

  const filteredSignals = activeSyncedSignals.filter(sig => {
    const matchesFilter = filter === 'All' || sig.direction === filter;
    const matchesSearch =
      sig.pair.toLowerCase().includes(searchQuery.toLowerCase()) ||
      sig.direction.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesFilter && matchesSearch;
  });

  const handleSyncGitHub = async () => {
    const count = await syncFromGitHub(false);
    setSyncToast(`Synced ${count} signal${count === 1 ? '' : 's'} from Supabase signals_history!`);
    setTimeout(() => setSyncToast(null), 4000);
  };

  const handleCopy = async (acsbSig: AcsbSignal) => {
    const text = formatAcsbSignalExact(acsbSig);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(textarea);
      }
    }
    setCopiedId(acsbSig.id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  const handleSendTelegram = (acsbSig: AcsbSignal) => {
    setTelegramModalSig(acsbSig);
    setTelegramSuccess(null);
    setTelegramError(null);
    setTelegramDispatching(false);
  };

  const confirmTelegramDispatch = async () => {
    if (!telegramModalSig) return;
    if (!telegramBotToken.trim() || !connectedChannel.trim()) {
      setTelegramError('Telegram Bot Token and Target Channel are not configured yet.');
      return;
    }

    setTelegramDispatching(true);
    setTelegramError(null);
    const res = await broadcastSignalToTelegram(telegramModalSig);
    setTelegramDispatching(false);

    if (res.ok) {
      setTelegramSuccess(`Delivered to ${res.chatUsername || connectedChannel} (Msg #${res.messageId || 'OK'})`);
      setTimeout(() => {
        setTelegramModalSig(null);
        setTelegramSuccess(null);
      }, 2200);
    } else {
      setTelegramError(res.error || 'Failed to send message via Telegram Bot API.');
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top Header */}
      <div className="flex items-center justify-between mb-3 z-10 relative">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-black tracking-tight text-white flex items-center gap-2">
              <Zap className="w-6 h-6 text-emerald-400" /> ACSB Signals Bot
            </h1>
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
          </div>
          <p className="text-xs text-[#94A3B8]">15m (1H/4H Align) • ≥82/84% TRIAD_V3 (2/3 DR+BM+CG) • Unlimited Active</p>
        </div>
        <button
          onClick={() => setCurrentScreen('portfolio')}
          className="flex items-center gap-1.5 bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 text-emerald-400 text-xs px-2.5 py-1.5 rounded-xl font-bold cursor-pointer transition-all"
          title="View all auto-synced signals in Real-Time Portfolio"
        >
          <Radio className="w-3.5 h-3.5 animate-pulse" />
          <span>{activeSyncedSignals.length} Active</span>
        </button>
      </div>

      {/* GitHub Live Auto-Sync Banner + Manual Sync Trigger */}
      <div className="bg-gradient-to-r from-emerald-950/40 via-[#131722] to-blue-950/40 border border-emerald-500/30 rounded-2xl p-3 mb-3 z-10 relative">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-extrabold text-emerald-400 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
              <span>Supabase Live Sync Active (15s)</span>
            </div>
            <p className="text-[10px] text-[#94A3B8] mt-0.5 leading-snug">
              Single source of truth: Supabase signals_history • ROI & TP/SL updated via Binance WebSocket.
            </p>
          </div>
          <button
            onClick={handleSyncGitHub}
            disabled={isSyncingGitHub}
            className="shrink-0 py-2 px-3 rounded-xl text-[11px] font-black bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 shadow-lg shadow-emerald-500/20 flex items-center gap-1 cursor-pointer transition-all disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingGitHub ? 'animate-spin' : ''}`} />
            <span>{isSyncingGitHub ? 'Syncing...' : 'Sync Live'}</span>
          </button>
        </div>

        {gitHubSyncError && (
          <div className="mt-2.5 bg-rose-500/20 border border-rose-500/40 rounded-xl px-3 py-2 text-[11px] font-bold text-rose-300 flex items-center justify-between gap-2">
            <span className="truncate">⚠ Supabase sync failed: {gitHubSyncError}</span>
            <button
              onClick={handleSyncGitHub}
              className="underline text-white shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {hasFeedError && (
          <div className="mt-2.5 bg-rose-500/20 border border-rose-500/40 rounded-xl px-3 py-2 text-[11px] font-bold text-rose-300 flex items-center justify-between gap-2">
            <span>⚠ API Connection Error</span>
            <button
              type="button"
              onClick={() => refetchNow()}
              className="underline text-white shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {syncToast && (
          <div className="mt-2.5 bg-emerald-500/20 border border-emerald-500/40 rounded-xl px-3 py-2 text-[11px] font-bold text-emerald-300 flex items-center justify-between gap-2">
            <span className="truncate">✅ {syncToast}</span>
            <button
              onClick={() => setCurrentScreen('portfolio')}
              className="underline text-white shrink-0 cursor-pointer"
            >
              Open Portfolio →
            </button>
          </div>
        )}
      </div>

      {/* Live Rule & Active Exchange Sizing Banner */}
      <button
        type="button"
        onClick={() => setCurrentScreen('autotrade')}
        className="w-full bg-[#131722]/90 border border-slate-800 hover:border-blue-500/40 rounded-2xl px-3 py-2 mb-3 flex items-center justify-between text-[10px] cursor-pointer transition-colors"
      >
        <span className="font-semibold text-slate-300 truncate">
          {activeExchangeInfo?.name || 'Binance Futures'} · ${investPerTradeUsd.toFixed(0)}/trade · {defaultLeverage}x
        </span>
        <span className="text-emerald-400 font-mono font-bold shrink-0 ml-2">+12% TP / -25% SL</span>
      </button>

      {/* Same-Pair Mutual Exclusion & Conflict Skipped Locks (Silent — Zero Telegram Alert) */}
      {combinedLockBlocks.length > 0 && (
        <div className="bg-[#131722]/95 border border-amber-500/35 rounded-2xl px-3 py-2.5 mb-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-bold text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>Mutual Exclusion Locks ({combinedLockBlocks.length})</span>
            </span>
            <span className="text-[9px] font-mono text-slate-400">No Telegram Sent</span>
          </div>
          <div className="space-y-1">
            {combinedLockBlocks.map((blk) => {
              const isConflict = blk.badge === 'CONFLICT_SKIPPED';
              return (
                <div
                  key={`${blk.symbol}-${blk.badge}`}
                  className="flex items-center justify-between gap-2 text-[10px] font-mono border-t border-slate-800/80 pt-1"
                >
                  <span className="text-white font-bold truncate">
                    {blk.symbol} {blk.timeframe ? `(${blk.timeframe})` : ''}
                  </span>
                  <span
                    className={`shrink-0 font-bold ${
                      isConflict ? 'text-amber-300' : 'text-rose-400'
                    }`}
                  >
                    {blk.badge}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* EMPTY STATE WITH RADAR/SCANNER ANIMATION (Only when 0 real active signals exist) */}
      {activeSyncedSignals.length === 0 ? (
        <div className="bg-[#131722]/90 border border-slate-800 rounded-3xl p-6 text-center shadow-2xl relative overflow-hidden backdrop-blur-md my-4">
          <div className="relative w-44 h-44 mx-auto mb-6 flex items-center justify-center">
            <div className="absolute inset-0 rounded-full border border-emerald-500/20 animate-ping opacity-25" />
            <div className="absolute w-36 h-36 rounded-full border border-emerald-500/30" />
            <div className="absolute w-24 h-24 rounded-full border border-emerald-500/40" />
            <div className="absolute w-12 h-12 rounded-full border border-emerald-500/60" />
            <div className="absolute inset-0 rounded-full bg-[conic-gradient(from_0deg,transparent_0_300deg,rgba(0,230,118,0.4)_360deg)] animate-spin" style={{ animationDuration: '3s' }} />
            <div className="w-8 h-8 rounded-full bg-emerald-500/30 border border-emerald-400 flex items-center justify-center text-emerald-400 z-10 shadow-[0_0_15px_#00E676]">
              <Radar className="w-4 h-4 animate-spin" />
            </div>
            <div className="absolute top-10 left-12 w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
            <div className="absolute bottom-12 right-14 w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          </div>

          <h2 className="text-base font-extrabold text-white mb-2 leading-snug">
            {isSyncingGitHub
              ? 'Loading Active Signals from Supabase...'
              : 'No High-Confidence Signals Currently.'}
          </h2>
          <p className="text-xs text-amber-400 font-semibold mb-4 font-mono">
            Waiting for High-Accuracy ≥82/84% 15m (TRIAD_V3) Setup...
          </p>

          <div className="bg-[#0B0E14] border border-slate-800 rounded-2xl p-3.5 mb-5 text-left text-[11px] font-mono text-[#94A3B8] space-y-1.5">
            <div className="flex items-center justify-between text-slate-300 font-bold border-b border-slate-800 pb-1.5">
              <span>● Source: Supabase signals_history</span>
              <span className="text-emerald-400">Rule: ≥82% L / ≥84% S + 2/3 Triad</span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span>Risk &amp; Confluence:</span>
              <span className="text-emerald-400 font-bold">5x Max • +12.0% Net TP / -25.0% Net SL</span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span>Bot Scanner Schedule:</span>
              <span className="text-blue-400 font-bold">Continuous 15m Cycle (24/7)</span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span>Frontend Auto-Refresh:</span>
              <span className="text-emerald-400 font-bold">Every 15 Seconds + Realtime</span>
            </div>
          </div>

          <div className="flex items-center justify-center gap-2">
            <button
              onClick={() => setCurrentScreen('analytics')}
              className="py-2.5 px-4 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-600/30 flex items-center gap-1.5 cursor-pointer"
            >
              <span>View Dynamic Scanner</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleSyncGitHub}
              className="py-2.5 px-4 rounded-xl text-xs font-bold bg-[#0B0E14] border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
            >
              Sync Supabase Now
            </button>
          </div>
        </div>
      ) : (
        /* STATE B: GENERATED SIGNAL CARDS (MATCHING EXACT TEXT FORMAT + AUTO-SYNCED TO PORTFOLIO) */
        <div className="space-y-4 z-10 relative">
          {/* Search & Direction Filters */}
          <div className="space-y-2.5">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#94A3B8]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search generated signal (e.g. KITE, SOL, BTC, PEPE)..."
                className="w-full bg-[#131722] border border-slate-800 focus:border-blue-500 rounded-2xl py-2.5 pl-10 pr-4 text-xs text-white outline-none transition-all placeholder:text-slate-500"
              />
            </div>

            <div className="flex gap-2">
              {(['All', 'LONG', 'SHORT'] as const).map((dir) => (
                <button
                  key={dir}
                  onClick={() => setFilter(dir)}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    filter === dir
                      ? dir === 'LONG'
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shadow-lg shadow-emerald-500/20'
                        : dir === 'SHORT'
                        ? 'bg-rose-500/20 text-rose-400 border border-rose-500/40 shadow-lg shadow-rose-500/20'
                        : 'bg-blue-600 text-white shadow-lg shadow-blue-600/30'
                      : 'bg-[#131722] border border-slate-800 text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {dir === 'All' ? `All (${activeSyncedSignals.length})` : dir === 'LONG' ? `Long / Buy` : `Short / Sell`}
                </button>
              ))}
            </div>
          </div>

          {/* Cards List */}
          {filteredSignals.length === 0 ? (
            <div className="text-center py-10 text-[#94A3B8] bg-[#131722] border border-slate-800 rounded-3xl">
              <p className="text-sm">No signals matching "{searchQuery}".</p>
            </div>
          ) : (
            filteredSignals.map((syncedSig) => {
              const sig = toAcsbSignalFormat(syncedSig);
              const isLong = syncedSig.direction === 'LONG';
              const isCopied = copiedId === syncedSig.id;
              const elapsedStr = formatElapsedPeriod(syncedSig.createdAtMs, nowMs);

              return (
                <div
                  key={syncedSig.id}
                  data-signal-id={syncedSig.id}
                  className={`bg-[#131722]/95 border rounded-3xl p-4 shadow-2xl transition-all relative overflow-hidden backdrop-blur-md ${
                    highlightedId === syncedSig.id
                      ? 'border-cyan-400 ring-2 ring-cyan-400/70 shadow-cyan-500/30'
                      : 'border-slate-800/90 hover:border-slate-700/80'
                  }`}
                >
                  {/* Top Glowing Header Badge */}
                  <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-slate-800/80">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                      <span className="text-[11px] font-black tracking-wide text-white font-mono truncate">
                        AMTOLA CRYPTO SIGNALS BOT(ACSB)
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`text-[10px] px-2 py-0.5 rounded-md font-bold uppercase ${
                        isLong
                          ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                          : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                      }`}>
                        {syncedSig.score}% {syncedSig.analysisSentiment}
                      </span>
                    </div>
                  </div>

                  {/* Verified Institutional Confluence Badge */}
                  {syncedSig.score >= 80 && (
                    <div className="flex items-center justify-between bg-gradient-to-r from-emerald-500/15 to-blue-500/10 border border-emerald-500/30 rounded-xl px-2.5 py-1.5 mb-2.5 text-[10px] font-mono">
                      <span className="text-emerald-300 font-bold flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Verified 15m + 1H/4H Confluence ({syncedSig.score}%)</span>
                      </span>
                      <span className="text-[9px] bg-emerald-500 text-slate-950 font-black px-1.5 py-0.5 rounded">
                        5x • +12% / -25% NET
                      </span>
                    </div>
                  )}

                  {/* Auto-Sync & Elapsed Timestamp Bar */}
                  <div className="flex items-center justify-between bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-2.5 py-1.5 mb-2.5 text-[10px] font-mono">
                    <button
                      onClick={() => setCurrentScreen('portfolio')}
                      className="flex items-center gap-1.5 text-emerald-400 font-bold hover:text-emerald-300 cursor-pointer"
                    >
                      <PieChart className="w-3 h-3" />
                      <span>● Auto-Synced to Portfolio ({syncedSig.status})</span>
                    </button>
                    <span className="text-slate-300 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-blue-400" />
                      <span>{elapsedStr}</span>
                    </span>
                  </div>

                  {/* Exact Text Layout Section - Coin & Direction */}
                  <div className="space-y-1 mb-2 font-mono text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-extrabold text-sm text-white">
                        🪙 Coin : <span className="text-emerald-400">{sig.coin}</span>
                      </span>
                      <span className="text-[10px] text-[#94A3B8]">{sig.exchange}</span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="font-extrabold text-sm">
                        𝓓𝓲𝓻𝓮𝓬𝓽𝓲𝓸𝓷 :{' '}
                        <span className={isLong ? 'text-emerald-400 font-black' : 'text-rose-400 font-black'}>
                          {sig.direction}
                        </span>
                      </span>
                      <span className="text-xs text-amber-300 font-bold bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">
                        Leverage : {sig.leverage}
                      </span>
                    </div>
                  </div>

                  {/* Real-Time Live Binance Price Indicator */}
                  <div className="bg-[#0B0E14] border border-slate-800/90 py-1.5 px-3 rounded-2xl mb-2 flex items-center justify-between font-mono text-[11px]">
                    <span className="flex items-center gap-1.5 text-rose-400 font-bold">
                      <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                      <span>🔴 LIVE PRICE:</span>
                    </span>
                    <span className={`font-black ${!getLivePrice(sig.coin) && hasFeedError ? 'text-rose-400' : 'text-white'}`}>
                      {(() => {
                        const lp = getLivePrice(sig.coin) || syncedSig.lastKnownPrice || syncedSig.entryPrice || 0;
                        if (!lp || lp <= 0) return hasFeedError ? 'API Connection Error' : 'Fetching...';
                        return `$${
                          lp >= 1000
                            ? lp.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                            : lp >= 1 ? lp.toFixed(2) : lp >= 0.01 ? lp.toFixed(5) : lp.toFixed(7)
                        }`;
                      })()}
                    </span>
                  </div>

                  {/* Entry Zone Pill */}
                  <div className={`py-2 px-3 rounded-2xl mb-2 flex items-center justify-center gap-2 font-mono border ${
                    syncedSig.entryHit
                      ? 'bg-cyan-950/30 border-cyan-500/40'
                      : 'bg-[#0B0E14] border-blue-500/30'
                  }`}>
                    <span className="text-xs font-bold text-blue-300 tracking-wide">
                      ★ Entry : {sig.entryRange} ★
                    </span>
                    {syncedSig.entryHit && (
                      <span className="text-[9px] bg-cyan-500 text-slate-950 font-black px-1.5 py-0.5 rounded">
                        EP HIT 🎯
                      </span>
                    )}
                  </div>

                  {/* Stoploss Box with Fire styling */}
                  <div className="bg-rose-950/20 border border-rose-500/30 py-2 px-3 rounded-2xl mb-3 text-center font-mono">
                    <span className="text-xs font-bold text-rose-400 tracking-wide">
                      🔥Stoploss : {sig.stopLoss} {sig.stopLossDetail}🔥
                    </span>
                  </div>

                  {/* Single Target (+12.0% Net ROI after trading fees) */}
                  {(() => {
                    const tp1 = sig.scalpingTargets[0];
                    const syncedTarget = syncedSig.targets.find((t) => t.level === 1);
                    const isHit = Boolean(syncedTarget?.hit || syncedSig.hit10PctRoi || syncedSig.highestTpHit >= 1);
                    return (
                      <div
                        className={`mb-3 rounded-2xl border p-3 font-mono ${
                          isHit
                            ? 'bg-emerald-500/15 border-emerald-500/40'
                            : 'bg-[#0B0E14]/85 border-emerald-500/25'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[10px] mb-1">
                          <span className="font-bold uppercase tracking-wider text-emerald-400">
                            Target (+12.0% Net ROI)
                          </span>
                          <span className="text-slate-400">BE @ +7.0% → +0.5%</span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-black text-white">
                            {tp1?.price || 'N/A'} {isHit ? '✅ HIT' : ''}
                          </span>
                          <span className="font-black text-emerald-400">
                            {tp1?.roi || '+12.0% Net ROI'}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Custom Investment & Risk Sizing Info */}
                  <div className="space-y-1 mb-3 bg-[#0B0E14] p-3 rounded-2xl border border-slate-800 font-mono text-[11px] tabular-nums">
                    <div className="text-slate-300 flex items-center justify-between">
                      <span>Your Margin :</span>
                      <span className="text-white font-bold">${investPerTradeUsd.toFixed(2)} ({defaultLeverage}x)</span>
                    </div>
                    <div className="text-slate-300 flex items-center justify-between">
                      <span>Position Size :</span>
                      <span className="text-white font-bold">${(investPerTradeUsd * defaultLeverage).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="text-slate-300 flex items-center justify-between">
                      <span>Est. TP / SL :</span>
                      <span className="font-bold">
                        <span className="text-emerald-400">+${(investPerTradeUsd * 0.12).toFixed(2)}</span>
                        <span className="text-slate-500 mx-1">/</span>
                        <span className="text-rose-400">-${(investPerTradeUsd * 0.25).toFixed(2)}</span>
                      </span>
                    </div>
                  </div>

                  {/* Direct Live Trade Action */}
                  <button
                    type="button"
                    onClick={() => openTradeModal(syncedSig)}
                    className={`w-full mb-2.5 py-2.5 px-3 rounded-2xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      isLong
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        : 'bg-rose-600 hover:bg-rose-500 text-white'
                    }`}
                  >
                    <Zap className="w-4 h-4" />
                    <span>
                      Trade {sig.direction} on {activeExchangeInfo?.name || 'Binance Futures'} (${investPerTradeUsd.toFixed(0)})
                    </span>
                  </button>

                  {/* Action Buttons: Copy Signal & Send to Telegram */}
                  <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                    <button
                      onClick={() => handleCopy(sig)}
                      className={`py-2.5 px-3 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        isCopied
                          ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/30'
                          : 'bg-[#0B0E14] border border-slate-700 hover:border-slate-500 text-white hover:bg-slate-800'
                      }`}
                    >
                      {isCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4 text-blue-400" />}
                      <span>{isCopied ? 'Copied Signal!' : 'Copy Signal'}</span>
                    </button>

                    <button
                      onClick={() => handleSendTelegram(sig)}
                      className="py-2.5 px-3 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 text-white shadow-lg shadow-sky-500/20 transition-all cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>Send to Telegram</span>
                    </button>
                  </div>

                  {/* Deep Institutional Details Button */}
                  <button
                    onClick={() => {
                      if (setSelectedSignal) {
                        setSelectedSignal({
                          id: syncedSig.id,
                          pair: sig.coin,
                          type: sig.direction === 'LONG' ? 'BUY' : 'SELL',
                          category: 'Futures',
                          entryZone: sig.entryRange,
                          tp1: sig.scalpingTargets[0]?.price || 'N/A',
                          tp2: sig.scalpingTargets[1]?.price || 'N/A',
                          tp3: sig.scalpingTargets[2]?.price || 'N/A',
                          stopLoss: sig.stopLoss,
                          confidenceScore: syncedSig.score,
                          riskLevel: syncedSig.score >= 88 ? 'Low' : 'Medium',
                          timeframe: syncedSig.timeframe || '15m',
                          status: 'ACTIVE',
                          exchange: sig.exchange || 'Binance',
                          createdAt: elapsedStr
                        });
                      }
                      setCurrentScreen('signal-detail');
                    }}
                    className="w-full mt-2.5 py-2 px-3 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 bg-gradient-to-r from-blue-600/15 via-blue-500/15 to-teal-500/15 border border-blue-500/35 hover:border-blue-400 text-blue-300 hover:text-white transition-all cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5 text-cyan-400" />
                    <span>View Institutional Confluence & Metrics →</span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Telegram Dispatch Confirmation Modal */}
      {telegramModalSig && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#131722] border border-sky-500/40 rounded-3xl p-5 max-w-sm w-full shadow-2xl relative">
            <button
              onClick={() => setTelegramModalSig(null)}
              className="absolute top-4 right-4 text-[#94A3B8] hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="w-12 h-12 rounded-2xl bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 mb-3">
              <Send className="w-6 h-6" />
            </div>

            <h3 className="text-base font-extrabold text-white mb-1">
              Dispatch to Telegram
            </h3>
            <p className="text-xs text-[#94A3B8] mb-4">
              {connectedChannel.trim() && telegramBotToken.trim() ? (
                <>
                  Send <strong className="text-white">{telegramModalSig.coin}</strong> signal directly to{' '}
                  <strong className="text-sky-400">{connectedChannel}</strong> via Telegram Bot API.
                </>
              ) : (
                <>
                  Configure your Telegram Bot Token and Channel ID first to broadcast{' '}
                  <strong className="text-white">{telegramModalSig.coin}</strong> live.
                </>
              )}
            </p>

            {telegramSuccess ? (
              <div className="bg-emerald-500/20 border border-emerald-500/40 rounded-2xl p-4 text-center text-emerald-400 mb-2">
                <CheckCircle2 className="w-8 h-8 mx-auto mb-1 text-emerald-400 animate-bounce" />
                <div className="text-xs font-bold">Signal Sent to Telegram ✅</div>
                <div className="text-[10px] text-emerald-300/80 mt-0.5">{telegramSuccess}</div>
              </div>
            ) : (
              <div className="space-y-3">
                {telegramError && (
                  <div className="bg-rose-500/15 border border-rose-500/40 rounded-2xl p-3 text-[11px] text-rose-300 flex flex-col gap-1.5">
                    <span className="font-semibold">{telegramError}</span>
                    <button
                      onClick={() => {
                        setTelegramModalSig(null);
                        setCurrentScreen('telegram');
                      }}
                      className="text-left underline text-sky-400 font-bold cursor-pointer"
                    >
                      Open Telegram Bot Settings →
                    </button>
                  </div>
                )}

                <div className="bg-[#0B0E14] p-3 rounded-2xl border border-slate-800 text-[11px] font-mono text-[#94A3B8] max-h-36 overflow-y-auto">
                  <div className="text-white font-bold mb-1">Preview Message:</div>
                  <pre className="whitespace-pre-wrap font-mono text-[10px] leading-tight text-slate-300">
                    {formatAcsbSignalExact(telegramModalSig)}
                  </pre>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setTelegramModalSig(null)}
                    className="py-2.5 rounded-xl text-xs font-bold bg-[#0B0E14] border border-slate-800 text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                  {!telegramBotToken.trim() || !connectedChannel.trim() ? (
                    <button
                      onClick={() => {
                        setTelegramModalSig(null);
                        setCurrentScreen('telegram');
                      }}
                      className="py-2.5 rounded-xl text-xs font-bold bg-sky-500 hover:bg-sky-400 text-white shadow-lg shadow-sky-500/30 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>Configure Bot</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      onClick={confirmTelegramDispatch}
                      disabled={telegramDispatching}
                      className="py-2.5 rounded-xl text-xs font-bold bg-sky-500 hover:bg-sky-400 text-white shadow-lg shadow-sky-500/30 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{telegramDispatching ? 'Sending...' : 'Broadcast Now'}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {/* Deep-Link Signal Detail Quick Modal */}
      {deepLinkDetailSig && (() => {
        const acsb = toAcsbSignalFormat(deepLinkDetailSig);
        const livePx = getLivePrice(deepLinkDetailSig.symbol);
        const isLong = deepLinkDetailSig.direction === 'LONG';
        const displayCode = deepLinkDetailSig.signalCode || `SIG-${deepLinkDetailSig.id.replace(/\D/g, '').slice(-4) || '001'}`;
        return (
          <div className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-4">
            <div className="w-full max-w-md bg-[#111827] border border-cyan-500/40 rounded-3xl p-5 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[10px] font-mono text-cyan-400 font-bold">
                    #{displayCode} • {deepLinkDetailSig.timeframe} • {deepLinkDetailSig.status}
                  </div>
                  <h3 className="text-lg font-black text-white flex items-center gap-2 mt-0.5">
                    <span>{deepLinkDetailSig.pair}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded font-black ${
                      isLong ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
                    }`}>
                      {deepLinkDetailSig.direction} {deepLinkDetailSig.leverageNum}x
                    </span>
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDeepLinkDetailSig(null)}
                  className="p-2 rounded-xl bg-slate-800/80 text-slate-300 hover:text-white cursor-pointer"
                  aria-label="Close detail view"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center font-mono">
                <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                  <div className="text-[10px] text-slate-400">Entry</div>
                  <div className="text-xs font-bold text-white mt-0.5">{deepLinkDetailSig.entryRange}</div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                  <div className="text-[10px] text-slate-400">Live Price</div>
                  <div className="text-xs font-bold text-cyan-300 mt-0.5">
                    {livePx > 0 ? `$${livePx >= 1 ? livePx.toFixed(4) : livePx.toFixed(6)}` : 'Syncing...'}
                  </div>
                </div>
                <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                  <div className="text-[10px] text-slate-400">Stop Loss</div>
                  <div className="text-xs font-bold text-rose-400 mt-0.5">${deepLinkDetailSig.stopLossFormatted}</div>
                </div>
              </div>

              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {deepLinkDetailSig.targets.map(tp => (
                  <div
                    key={tp.level}
                    className={`flex items-center justify-between px-3 py-1.5 rounded-xl text-xs font-mono border ${
                      tp.hit
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                    }`}
                  >
                    <span className="font-bold">{tp.label} {tp.hit ? '✅' : ''}</span>
                    <span>${tp.priceFormatted}</span>
                    <span className="text-emerald-400">+{tp.expectedRoiPct.toFixed(1)}%</span>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDeepLinkDetailSig(null)}
                  className="py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                >
                  Back to Card
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = deepLinkDetailSig;
                    setDeepLinkDetailSig(null);
                    if (setSelectedSignal) {
                      setSelectedSignal({
                        id: target.id,
                        pair: acsb.coin,
                        type: acsb.direction === 'LONG' ? 'BUY' : 'SELL',
                        category: 'Futures',
                        entryZone: acsb.entryRange,
                        tp1: acsb.scalpingTargets[0]?.price || 'N/A',
                        tp2: acsb.scalpingTargets[1]?.price || 'N/A',
                        tp3: acsb.scalpingTargets[2]?.price || 'N/A',
                        stopLoss: acsb.stopLoss,
                        confidenceScore: target.score,
                        riskLevel: target.score >= 88 ? 'Low' : 'Medium',
                        timeframe: target.timeframe || '15m',
                        status: 'ACTIVE',
                        exchange: acsb.exchange || 'Binance',
                        createdAt: formatElapsedPeriod(target.createdAtMs, nowMs)
                      });
                    }
                    setCurrentScreen('signal-detail');
                  }}
                  className="py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs cursor-pointer"
                >
                  Full Metrics & Chart →
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Multi-Exchange Live Order Execution Modal */}
      {tradeModalSig && (() => {
        const chosenEx = exchanges.find((e) => e.id === tradeExchange) || exchanges[0];
        const parsedMargin = Number(tradeMarginInput);
        const safeMargin = Number.isFinite(parsedMargin) && parsedMargin >= 5 ? parsedMargin : 0;
        const posSize = safeMargin * tradeLevInput;
        const tp1 = tradeModalSig.targets.find((t) => t.level === 1);
        const isLongOrder = tradeModalSig.direction === 'LONG';
        return (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[95] flex items-end sm:items-center justify-center p-4">
            <div className="bg-[#131722] border border-slate-700 rounded-2xl p-5 max-w-sm w-full shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    {tradeModalSig.pair} ·{' '}
                    <span className={isLongOrder ? 'text-emerald-400' : 'text-rose-400'}>
                      {tradeModalSig.direction} {tradeLevInput}x
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Market entry with attached TP (+12%) &amp; SL (-25%)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTradeModalSig(null)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Close trade modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div>
                <label className="text-xs text-slate-400 block mb-1.5">Select Exchange</label>
                <div className="grid grid-cols-5 gap-1 bg-[#0B0E14] p-1 rounded-xl border border-slate-800">
                  {exchanges.map((ex) => (
                    <button
                      key={ex.id}
                      type="button"
                      onClick={() => setTradeExchange(ex.id)}
                      className={`py-2 px-1 rounded-lg text-[10px] font-bold transition-colors cursor-pointer truncate ${
                        tradeExchange === ex.id
                          ? 'bg-blue-600 text-white'
                          : ex.connected
                          ? 'text-emerald-400 hover:text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {ex.id === 'binance'
                        ? 'Binance'
                        : ex.id === 'bybit'
                        ? 'Bybit'
                        : ex.id === 'okx'
                        ? 'OKX'
                        : ex.id === 'bitget'
                        ? 'Bitget'
                        : 'Gate.io'}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between text-[11px] mt-1.5">
                  <span className={chosenEx.connected ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
                    {chosenEx.connected
                      ? `${chosenEx.name} connected${chosenEx.availableBalanceUsd !== null ? ` ($${chosenEx.availableBalanceUsd.toFixed(2)})` : ''}`
                      : `${chosenEx.name} not connected`}
                  </span>
                  {!chosenEx.connected && (
                    <button
                      type="button"
                      onClick={() => {
                        setTradeModalSig(null);
                        setCurrentScreen('autotrade');
                      }}
                      className="text-blue-400 underline font-semibold cursor-pointer"
                    >
                      Connect Key
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="modal-margin-input" className="text-xs text-slate-400 block mb-1">
                    Margin (USDT)
                  </label>
                  <input
                    id="modal-margin-input"
                    type="number"
                    min={0.1}
                    max={100000}
                    step="any"
                    value={tradeMarginInput}
                    onChange={(e) => setTradeMarginInput(e.target.value)}
                    className="w-full bg-[#0B0E14] border border-slate-700 focus:border-blue-500 rounded-xl px-3 py-2 text-sm font-mono font-bold text-white tabular-nums outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="modal-lev-select" className="text-xs text-slate-400 block mb-1">
                    Leverage
                  </label>
                  <select
                    id="modal-lev-select"
                    value={tradeLevInput}
                    onChange={(e) => setTradeLevInput(Number(e.target.value))}
                    className="w-full bg-[#0B0E14] border border-slate-700 focus:border-blue-500 rounded-xl px-3 py-2 text-sm font-mono font-bold text-white outline-none"
                  >
                    {[1, 2, 3, 5, 10, 15, 20, 30, 50].map((l) => (
                      <option key={l} value={l}>
                        {l}x
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {posSize > 0 && posSize < 5 && (
                <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
                  Order size (${posSize.toFixed(2)}) is below Binance&apos;s $5 minimum notional. Use at least ${(5 / Math.max(1, tradeLevInput)).toFixed(2)} margin at {tradeLevInput}x.
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-400 font-sans">Size</div>
                  <div className="font-bold text-white">${posSize.toFixed(0)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 font-sans">TP (+12%)</div>
                  <div className="font-bold text-emerald-400">
                    {tp1 ? `$${tp1.priceFormatted}` : '--'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 font-sans">SL (-25%)</div>
                  <div className="font-bold text-rose-400">
                    ${tradeModalSig.stopLossFormatted}
                  </div>
                </div>
              </div>

              {tradeFeedback && (
                <div
                  className={`text-xs rounded-xl px-3 py-2 border ${
                    tradeFeedback.ok
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                  }`}
                >
                  {tradeFeedback.text}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTradeModalSig(null)}
                  className="py-2.5 rounded-xl bg-[#0B0E14] border border-slate-700 text-slate-300 hover:text-white text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={tradeSubmitting || safeMargin < 5}
                  onClick={() => void confirmLiveOrder()}
                  className={`py-2.5 rounded-xl text-xs font-extrabold text-white cursor-pointer disabled:opacity-50 ${
                    isLongOrder ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-rose-600 hover:bg-rose-500'
                  }`}
                >
                  {tradeSubmitting ? 'Placing Order...' : `Place ${tradeModalSig.direction} Order`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
