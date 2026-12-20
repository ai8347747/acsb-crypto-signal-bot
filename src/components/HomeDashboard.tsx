import React, { useEffect, useState } from 'react';
import { 
  Bell, BellRing, BellOff, Crown, Sparkles, Zap, BarChart3, Bot, PieChart, BookOpen, History,
  Activity, Search, Send, TrendingUp, TrendingDown, ShieldCheck, ArrowUpRight, Award, Headphones, Globe, Radio, Sliders, ChevronRight, Filter
} from 'lucide-react';
import { ScreenType, CryptoSignal } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { useAuth } from '../context/AuthContext';
import { DEFAULT_PORTFOLIO_TIMEZONE, formatLiveTimestamp } from '../utils/tradeOutcome';
import {
  isPushNotificationsEnabled,
  setPushNotificationsEnabled,
  getNotificationPermissionState,
  requestNotificationPermissionAndRegisterFcm,
  getNotificationHistory,
  getSavedFcmToken,
  saveFcmTokenToFirestore
} from '../services/notifications';
import { PythonEngineStatusBadge } from './PythonEngineStatusBadge';

const OVERVIEW_COINS = [
  { symbol: 'BTC', name: 'Bitcoin' },
  { symbol: 'ETH', name: 'Ethereum' },
  { symbol: 'BNB', name: 'Binance Coin' },
  { symbol: 'SOL', name: 'Solana' }
];

interface HomeProps {
  setCurrentScreen: (screen: ScreenType) => void;
  signals?: CryptoSignal[];
  setSelectedSignal: (sig: CryptoSignal) => void;
}

export const HomeDashboard: React.FC<HomeProps> = ({ setCurrentScreen, setSelectedSignal }) => {
  const {
    prices,
    isConnected,
    isWebSocketActive,
    pollError,
    getLivePrice,
    getPriceData,
    refetchNow,
    syncedSignals,
    todayAllSignals,
    todayWin10Signals,
    todayLossSignals,
    todayPendingSignals,
    todayBreakevenSignals,
    syncFromGitHub,
    setPortfolioFilter,
    toAcsbSignalFormat
  } = useSignalSync();
  const { user } = useAuth();
  const [pushEnabled, setPushEnabled] = useState<boolean>(() => isPushNotificationsEnabled());
  const [permState, setPermState] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [unreadCount, setUnreadCount] = useState<number>(
    () => getNotificationHistory().filter((n) => !n.read).length
  );
  const [alertStatusToast, setAlertStatusToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [enablingAlerts, setEnablingAlerts] = useState(false);
  const [scanFunnel, setScanFunnel] = useState<{
    cycleNumber: number;
    totalPairsLoaded: number;
    pairsFetchedOk: number;
    pairsFetchFailed: number;
    rejectedHtf: number;
    rejectedAdx: number;
    rejectedVolumeVwap: number;
    rejectedConfluence: number;
    rejectedRrCooldownCap: number;
    totalSignalsEmitted: number;
    topNearMiss?: { pair: string; confluenceScore: number; minConfluenceScore: number } | null;
  } | null>(null);

  const [liveSummary, setLiveSummary] = useState<{
    dateKey: string;
    timeZone: string;
    formattedTimestamp: string;
    serverTimeMs: number;
    latencyMs: number;
    counts: {
      totalCoins: number;
      uniqueSymbols: number;
      win10: number;
      loss: number;
      pending: number;
      breakeven: number;
    };
  } | null>(null);
  const [summaryError, setSummaryError] = useState<boolean>(false);
  const [apiPingMs, setApiPingMs] = useState<number | null>(null);
  const [nowClockMs, setNowClockMs] = useState<number>(() => Date.now());
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);

  const fetchLiveSummary = React.useCallback(async () => {
    const start = performance.now();
    try {
      const res = await fetch(
        `/api/portfolio/live-summary?tz=${encodeURIComponent(DEFAULT_PORTFOLIO_TIMEZONE)}`,
        { cache: 'no-store' }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json?.ok || !json?.counts) throw new Error('Invalid summary payload');
      const rtt = Math.round(performance.now() - start);
      setApiPingMs(rtt);
      setSummaryError(false);
      if (typeof json.serverTimeMs === 'number' && Number.isFinite(json.serverTimeMs)) {
        setServerOffsetMs(json.serverTimeMs - Date.now());
      }
      setLiveSummary({
        dateKey: String(json.dateKey || ''),
        timeZone: String(json.timeZone || DEFAULT_PORTFOLIO_TIMEZONE),
        formattedTimestamp: String(json.formattedTimestamp || formatLiveTimestamp(Date.now(), DEFAULT_PORTFOLIO_TIMEZONE)),
        serverTimeMs: Number(json.serverTimeMs || Date.now()),
        latencyMs: Number(json.latencyMs ?? rtt),
        counts: {
          totalCoins: Number(json.counts.totalCoins || 0),
          uniqueSymbols: Number(json.counts.uniqueSymbols || 0),
          win10: Number(json.counts.win10 || 0),
          loss: Number(json.counts.loss || 0),
          pending: Number(json.counts.pending || 0),
          breakeven: Number(json.counts.breakeven || 0)
        }
      });
    } catch {
      setSummaryError(true);
    }
  }, []);

  useEffect(() => {
    void fetchLiveSummary();
    const timer = setInterval(() => void fetchLiveSummary(), 7_000);
    return () => clearInterval(timer);
  }, [fetchLiveSummary]);

  useEffect(() => {
    const clock = setInterval(() => setNowClockMs(Date.now()), 1_000);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    let active = true;
    const fetchFunnel = async () => {
      try {
        const res = await fetch('/api/scanner/diagnostics');
        if (!res.ok) return;
        const json = await res.json();
        const f = json?.funnel;
        if (active && f) {
          setScanFunnel({
            cycleNumber: Number(f.cycleNumber || 0),
            totalPairsLoaded: Number(f.totalPairsLoaded || 0),
            pairsFetchedOk: Number(f.pairsFetchedOk || 0),
            pairsFetchFailed: Number(f.pairsFetchFailed || 0),
            rejectedHtf: Number(f.rejectedHtf || 0),
            rejectedAdx: Number(f.rejectedAdx || 0),
            rejectedVolumeVwap: Number(f.rejectedVolumeVwap || 0),
            rejectedConfluence: Number(f.rejectedConfluence || 0),
            rejectedRrCooldownCap: Number(f.rejectedRrCooldownCap || 0),
            totalSignalsEmitted: Number(f.totalSignalsEmitted || 0),
            topNearMiss: Array.isArray(f.topNearMisses) && f.topNearMisses.length > 0 ? f.topNearMisses[0] : null
          });
        }
      } catch {
        // Non-blocking telemetry
      }
    };
    fetchFunnel();
    const t = setInterval(fetchFunnel, 20_000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    const syncNotifState = () => {
      setPushEnabled(isPushNotificationsEnabled());
      setPermState(getNotificationPermissionState());
      setUnreadCount(getNotificationHistory().filter((n) => !n.read).length);
    };
    window.addEventListener('acsb-notification-added', syncNotifState);
    window.addEventListener('acsb-push-pref-changed', syncNotifState);
    return () => {
      window.removeEventListener('acsb-notification-added', syncNotifState);
      window.removeEventListener('acsb-push-pref-changed', syncNotifState);
    };
  }, []);

  const handleToggleTopBellPush = async () => {
    if (enablingAlerts) return;
    if (!pushEnabled || permState !== 'granted') {
      setEnablingAlerts(true);
      try {
        setPushNotificationsEnabled(true);
        setPushEnabled(true);
        const res = await requestNotificationPermissionAndRegisterFcm(undefined, {
          forceSyncFirestore: true
        });
        setPermState(res.permission);
        if (res.permission !== 'granted') {
          setPushNotificationsEnabled(false);
          setPushEnabled(false);
        }
        setAlertStatusToast({
          ok: res.permission === 'granted' && (res.firestoreSaved ?? true),
          text: res.message
        });
        setTimeout(() => setAlertStatusToast(null), 4500);
      } finally {
        setEnablingAlerts(false);
      }
    } else {
      setPushNotificationsEnabled(false);
      setPushEnabled(false);
      const existingToken = getSavedFcmToken();
      if (existingToken) {
        void saveFcmTokenToFirestore(existingToken, { force: true, enabled: false });
      }
      setAlertStatusToast({ ok: true, text: 'Push alerts paused on this device.' });
      setTimeout(() => setAlertStatusToast(null), 3000);
    }
  };
  const displayName = user
    ? user.displayName || user.email?.split('@')[0] || 'ACSB Trader'
    : 'Guest Trader';
  const initials = displayName
    .split(/[\s.@_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase() || 'AC';
  const features = [
    { id: 'signals' as ScreenType, label: 'Signals', icon: Zap, color: 'from-amber-500 to-yellow-400' },
    { id: 'scanner' as ScreenType, label: 'Scanner', icon: Search, color: 'from-blue-600 to-cyan-400' },
    { id: 'ai-analysis' as ScreenType, label: 'AI Bot', icon: Bot, color: 'from-purple-600 to-indigo-500' },
    { id: 'analytics' as ScreenType, label: 'Analytics', icon: BarChart3, color: 'from-emerald-500 to-teal-400' },
    { id: 'portfolio' as ScreenType, label: 'Portfolio', icon: PieChart, color: 'from-pink-500 to-rose-400' },
    { id: 'journal' as ScreenType, label: 'Journal', icon: BookOpen, color: 'from-blue-500 to-indigo-500' },
    { id: 'indicators' as ScreenType, label: 'Indicators', icon: Activity, color: 'from-amber-600 to-orange-500' },
    { id: 'telegram' as ScreenType, label: 'Telegram', icon: Send, color: 'from-sky-400 to-blue-600' },
    { id: 'history' as ScreenType, label: 'History', icon: History, color: 'from-cyan-500 via-teal-400 to-emerald-500' },
    { id: 'leaderboard' as ScreenType, label: 'Rankings', icon: Award, color: 'from-emerald-400 to-green-600' },
    { id: 'support' as ScreenType, label: 'Support', icon: Headphones, color: 'from-violet-500 to-purple-600' },
    { id: 'settings' as ScreenType, label: 'Settings', icon: Sliders, color: 'from-slate-600 to-slate-700' },
  ];

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-72 h-72 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-72 h-72 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-3 min-w-0">
          <div 
            onClick={() => setCurrentScreen('profile')} 
            className="w-12 h-12 shrink-0 rounded-2xl bg-gradient-to-tr from-blue-600 to-emerald-400 p-[2px] cursor-pointer"
          >
            {user?.photoURL ? (
              <img
                src={user.photoURL}
                alt={displayName}
                referrerPolicy="no-referrer"
                className="w-full h-full rounded-[14px] object-cover bg-[#111827]"
              />
            ) : (
              <div className="w-full h-full bg-[#111827] rounded-[14px] flex items-center justify-center font-bold text-lg text-emerald-400">
                {initials}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm truncate">{displayName}</span>
              <span className="bg-gradient-to-r from-amber-500 to-yellow-400 text-slate-950 text-[9px] font-black px-1.5 py-0.5 rounded-md flex items-center gap-1 shadow-sm shrink-0">
                <Crown className="w-3 h-3" /> {user ? 'VIP' : 'LIVE'}
              </span>
            </div>
            <p className="text-xs text-[#94A3B8] truncate">
              {user?.email || 'Guest Live Session'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleToggleTopBellPush}
            disabled={enablingAlerts}
            title={
              pushEnabled && permState === 'granted'
                ? 'Push Alerts Enabled (Tap to mute)'
                : 'Enable Background Push Alerts'
            }
            className={`px-2.5 h-10 rounded-2xl border flex items-center gap-1.5 text-[11px] font-bold transition-all cursor-pointer disabled:opacity-60 ${
              pushEnabled && permState === 'granted'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#111827] border-slate-800 text-[#94A3B8] hover:text-white'
            }`}
          >
            {pushEnabled && permState === 'granted' ? (
              <BellRing className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <BellOff className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>{enablingAlerts ? 'Enabling...' : pushEnabled && permState === 'granted' ? 'Alerts ON' : 'Enable Alerts'}</span>
          </button>

          <button 
            type="button"
            onClick={() => setCurrentScreen('notifications')}
            className="w-10 h-10 rounded-2xl bg-[#111827] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white relative cursor-pointer"
            title="Notification Center"
          >
            <Bell className="w-5 h-5" />
            {(unreadCount > 0 || (pushEnabled && permState === 'granted')) && (
              <>
                <span className="absolute top-2 right-2 w-2 h-2 bg-emerald-400 rounded-full animate-ping" />
                <span className="absolute top-2 right-2 w-2 h-2 bg-emerald-400 rounded-full" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Live Remote Python Quant Engine Connection Status */}
      <div className="mb-5">
        <PythonEngineStatusBadge
          livePingMs={apiPingMs}
          lastSyncedLabel={
            liveSummary?.serverTimeMs
              ? new Intl.DateTimeFormat('en-US', {
                  timeZone: DEFAULT_PORTFOLIO_TIMEZONE,
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                  hour12: true
                }).format(new Date(liveSummary.serverTimeMs))
              : null
          }
        />
      </div>

      {alertStatusToast && (
        <div className={`mb-4 rounded-2xl px-3.5 py-2.5 text-xs font-semibold border ${
          alertStatusToast.ok
            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
            : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
        }`}>
          {alertStatusToast.text}
        </div>
      )}

      {/* Today's Portfolio Summary & Live Coin Performance Card */}
      {(() => {
        const isFeedDisconnected = Boolean(
          summaryError || (pollError && !isConnected && !isWebSocketActive)
        );
        const liveTimestampText = formatLiveTimestamp(
          nowClockMs + serverOffsetMs,
          DEFAULT_PORTFOLIO_TIMEZONE
        );
        // Prefer live WebSocket-updated context lists (exact 1:1 parity with Portfolio tab);
        // fall back to fresh backend /api/portfolio/live-summary counts on initial hydration.
        const hasContextToday = todayAllSignals.length > 0 || syncedSignals.length > 0;
        const totalTodayCount = hasContextToday
          ? todayAllSignals.length
          : liveSummary?.counts.totalCoins ?? 0;
        const win10TodayCount = hasContextToday
          ? todayWin10Signals.length
          : liveSummary?.counts.win10 ?? 0;
        const lossTodayCount = hasContextToday
          ? todayLossSignals.length
          : liveSummary?.counts.loss ?? 0;
        const pendingTodayCount = hasContextToday
          ? todayPendingSignals.length
          : liveSummary?.counts.pending ?? 0;
        const beTodayCount = hasContextToday
          ? todayBreakevenSignals.length
          : liveSummary?.counts.breakeven ?? 0;

        return (
          <div className="bg-gradient-to-b from-[#0C1424] to-[#080E18] border border-cyan-500/30 rounded-3xl p-5 mb-4 relative overflow-hidden shadow-xl">
            <div className="flex items-start gap-3.5">
              <div className="w-11 h-11 rounded-2xl bg-cyan-500/10 border border-cyan-400/30 flex items-center justify-center shrink-0 mt-0.5">
                <PieChart className="w-5 h-5 text-cyan-400" />
              </div>
              <div className="min-w-0">
                <h1 className="text-[17px] font-bold text-white leading-snug tracking-tight font-mono">
                  Today&apos;s Portfolio Summary &amp; Live Coin Performance
                </h1>
                <p className="text-xs text-[#94A3B8] mt-1 leading-relaxed">
                  Tap any number to view those crypto signals in detail in Portfolio
                </p>
              </div>
            </div>

            <div className="mt-3.5 flex items-center justify-between gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border font-mono ${
                  isFeedDisconnected
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : 'bg-emerald-500/12 border-emerald-500/35 text-emerald-400'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isFeedDisconnected
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-emerald-400 animate-pulse'
                  }`}
                />
                <span className="truncate">
                  {isFeedDisconnected
                    ? 'Reconnecting...'
                    : `Real-Time Synced • ${liveTimestampText}`}
                </span>
              </span>

              {isFeedDisconnected && (
                <button
                  type="button"
                  onClick={() => {
                    void refetchNow();
                    void fetchLiveSummary();
                    void syncFromGitHub(false);
                  }}
                  className="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 rounded-lg text-[11px] font-bold text-amber-200 cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>

            <div className="border-t border-slate-800/80 my-4" />

            {/* 2x2 Interactive Stat Cards — Strictly Today's Live Signals */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setPortfolioFilter('today_all');
                  setCurrentScreen('portfolio');
                }}
                className="min-h-[112px] bg-[#111A2B] hover:bg-[#162136] border border-slate-700/60 hover:border-slate-500/70 rounded-2xl p-4 text-left transition-all active:scale-[0.98] cursor-pointer flex flex-col justify-between"
              >
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 font-mono">
                  TOTAL COINS
                </div>
                <div className="text-3xl font-extrabold text-white font-mono tabular-nums leading-none my-1.5">
                  {totalTodayCount}
                </div>
                <div className="text-xs text-slate-400">
                  {beTodayCount > 0
                    ? `${beTodayCount} BE <10% • View →`
                    : totalTodayCount === 0
                    ? 'No signals today'
                    : 'View Today →'}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPortfolioFilter('today_tp');
                  setCurrentScreen('portfolio');
                }}
                className="min-h-[112px] bg-[#0B1B24] hover:bg-[#0F242E] border border-emerald-500/45 hover:border-emerald-400/75 rounded-2xl p-4 text-left transition-all active:scale-[0.98] cursor-pointer flex flex-col justify-between"
              >
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 font-mono">
                  10%+ ROI
                </div>
                <div className="text-3xl font-extrabold text-emerald-400 font-mono tabular-nums leading-none my-1.5">
                  {win10TodayCount}
                </div>
                <div className="text-xs text-emerald-400/85">View Details →</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPortfolioFilter('today_sl');
                  setCurrentScreen('portfolio');
                }}
                className="min-h-[112px] bg-[#191220] hover:bg-[#23172B] border border-rose-500/45 hover:border-rose-400/75 rounded-2xl p-4 text-left transition-all active:scale-[0.98] cursor-pointer flex flex-col justify-between"
              >
                <div className="text-[11px] font-bold uppercase tracking-wider text-rose-400 font-mono">
                  LOSS COINS
                </div>
                <div className="text-3xl font-extrabold text-rose-400 font-mono tabular-nums leading-none my-1.5">
                  {lossTodayCount}
                </div>
                <div className="text-xs text-rose-400/85">View Details →</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPortfolioFilter('today_pending');
                  setCurrentScreen('portfolio');
                }}
                className="min-h-[112px] bg-[#181620] hover:bg-[#221F2D] border border-amber-500/45 hover:border-amber-400/75 rounded-2xl p-4 text-left transition-all active:scale-[0.98] cursor-pointer flex flex-col justify-between"
              >
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-400 font-mono">
                  PENDING
                </div>
                <div className="text-3xl font-extrabold text-amber-400 font-mono tabular-nums leading-none my-1.5">
                  {pendingTodayCount}
                </div>
                <div className="text-xs text-amber-400/85">View Active →</div>
              </button>
            </div>

            {totalTodayCount === 0 && (
              <div className="mt-3 text-center text-[11px] font-mono text-slate-400">
                No signals triggered today yet ({liveSummary?.dateKey || 'Today'} • Asia/Dhaka)
              </div>
            )}
          </div>
        );
      })()}

      {/* Compact 24/7 Scan Funnel Telemetry */}
      <button
        type="button"
        onClick={() => setCurrentScreen('analytics')}
        className="w-full mb-6 bg-[#0B121A] hover:bg-slate-900/90 border border-slate-800 hover:border-blue-500/40 rounded-2xl px-3.5 py-2.5 text-left transition-all cursor-pointer"
      >
        <div className="flex items-center justify-between text-[10px]">
          <span className="font-bold uppercase tracking-wider text-blue-400">
            Scan Funnel {scanFunnel?.cycleNumber ? `#${scanFunnel.cycleNumber}` : ''}
          </span>
          <span className="font-mono text-slate-400">
            {scanFunnel
              ? `${scanFunnel.pairsFetchedOk}/${scanFunnel.totalPairsLoaded} OK · ${scanFunnel.totalSignalsEmitted} Emitted`
              : 'Loading funnel...'}
          </span>
        </div>
        {scanFunnel && (
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-300">
            <span>
              HTF:{scanFunnel.rejectedHtf} ADX:{scanFunnel.rejectedAdx} Vol:{scanFunnel.rejectedVolumeVwap} Score:{scanFunnel.rejectedConfluence}
            </span>
            {scanFunnel.topNearMiss && (
              <span className="text-amber-300 truncate">
                Best: {scanFunnel.topNearMiss.pair} ({scanFunnel.topNearMiss.confluenceScore}/{scanFunnel.topNearMiss.minConfluenceScore})
              </span>
            )}
          </div>
        )}
      </button>

      {/* Quick Features Grid */}
      <div className="mb-6">
        <div className="flex justify-between items-center mb-3">
          <h2 className="text-sm font-bold text-white uppercase tracking-wider">Quick Features</h2>
          <button onClick={() => setCurrentScreen('signals')} className="text-xs text-blue-400 hover:underline">View All</button>
        </div>
        <div className="grid grid-cols-4 gap-3">
          {features.map((f) => {
            const Icon = f.icon;
            return (
              <button
                key={f.id}
                onClick={() => {
                  if (f.id === 'portfolio') {
                    setPortfolioFilter('all');
                  }
                  setCurrentScreen(f.id);
                }}
                className="bg-[#111827] border border-slate-800 hover:border-slate-700 p-3 rounded-2xl flex flex-col items-center gap-2 transition-all transform active:scale-95 cursor-pointer group"
              >
                {f.id === 'history' ? (
                  <div className={`relative w-11 h-11 rounded-xl bg-gradient-to-tr ${f.color} flex items-center justify-center shadow-lg shadow-emerald-500/20 group-hover:scale-105 transition-all overflow-hidden`}>
                    <svg
                      viewBox="0 0 36 36"
                      className="w-8 h-8 text-white motion-safe:animate-[spin_10s_linear_infinite] motion-reduce:animate-none opacity-80"
                      aria-hidden="true"
                    >
                      <circle
                        cx="18"
                        cy="18"
                        r="14"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeDasharray="6 4 2 4"
                        strokeLinecap="round"
                      />
                    </svg>
                    <History className="w-5 h-5 text-white absolute inset-0 m-auto group-hover:-rotate-45 transition-transform duration-300 drop-shadow" />
                  </div>
                ) : (
                  <div className={`w-11 h-11 rounded-xl bg-gradient-to-tr ${f.color} flex items-center justify-center shadow-lg group-hover:scale-105 transition-all`}>
                    <Icon className="w-5 h-5 text-white" />
                  </div>
                )}
                <span className="text-[11px] font-medium text-[#94A3B8] group-hover:text-white truncate w-full text-center">
                  {f.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Market Breadth & Sentiment */}
      {(() => {
        const hasFeedError = Boolean(pollError && !isConnected && !isWebSocketActive);
        const liveTicks = Object.values(prices).filter(t => t && t.price > 0);
        const totalTicks = liveTicks.length;
        const greenCount = liveTicks.filter(t => t.change24h >= 0).length;
        const bullishPct = totalTicks > 0 ? Math.round((greenCount / totalTicks) * 100) : null;
        const sentimentLabel =
          bullishPct === null
            ? hasFeedError
              ? 'API Connection Error'
              : 'Loading Live Feed...'
            : bullishPct >= 65
            ? '🟢 Bullish Momentum'
            : bullishPct >= 45
            ? '🟡 Neutral / Mixed'
            : '🔴 Bearish Pressure';
        const topSynced = syncedSignals[0];
        const topSignalCard: CryptoSignal | null = topSynced
          ? (() => {
              const acsb = toAcsbSignalFormat(topSynced);
              return {
                id: topSynced.id,
                pair: acsb.coin,
                type: acsb.direction === 'LONG' ? 'BUY' : 'SELL',
                category: 'Futures',
                entryZone: acsb.entryRange,
                tp1: acsb.scalpingTargets[0]?.price || 'N/A',
                tp2: acsb.scalpingTargets[1]?.price || 'N/A',
                tp3: acsb.scalpingTargets[2]?.price || 'N/A',
                stopLoss: acsb.stopLoss,
                confidenceScore: topSynced.score,
                riskLevel: topSynced.score >= 88 ? 'Low' : 'Medium',
                timeframe: topSynced.timeframe || '1H',
                status: acsb.status,
                exchange: acsb.exchange || 'Binance',
                createdAt: acsb.timeAgo
              };
            })()
          : null;

        return (
          <>
            <div className="grid grid-cols-2 gap-3 mb-6">
              <div className="bg-[#111827] border border-slate-800 p-4 rounded-2xl">
                <div className="text-xs text-[#94A3B8] mb-1">Live Market Breadth</div>
                <div className={`text-xl font-black ${bullishPct === null ? 'text-slate-400' : bullishPct >= 50 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {bullishPct !== null ? `${bullishPct} / 100` : '--'}
                </div>
                <div className={`text-[10px] font-semibold mt-1 ${hasFeedError && bullishPct === null ? 'text-rose-400' : 'text-emerald-400'}`}>{sentimentLabel}</div>
              </div>
              <div className="bg-[#111827] border border-slate-800 p-4 rounded-2xl">
                <div className="text-xs text-[#94A3B8] mb-1">Market Sentiment</div>
                <div className={`text-xl font-black ${hasFeedError && bullishPct === null ? 'text-rose-400 text-sm' : 'text-blue-400'}`}>
                  {bullishPct !== null
                    ? `${bullishPct >= 50 ? 'Bullish' : 'Bearish'} ${bullishPct >= 50 ? bullishPct : 100 - bullishPct}%`
                    : hasFeedError
                    ? 'API Connection Error'
                    : 'Syncing...'}
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-1">
                  {totalTicks > 0
                    ? `${greenCount}/${totalTicks} pairs green (24H)`
                    : hasFeedError
                    ? 'Unable to reach live market APIs'
                    : 'Connecting to live feed'}
                </div>
              </div>
            </div>

            {/* Market Overview List */}
            <div className="mb-6">
              <div className="flex justify-between items-center mb-3">
                <h2 className="text-sm font-bold text-white uppercase tracking-wider">Market Overview</h2>
                <button onClick={() => setCurrentScreen('scanner')} className="text-xs text-blue-400 hover:underline">Scanner</button>
              </div>
              <div className="space-y-2.5">
                {OVERVIEW_COINS.map((coin) => {
                  const pd = getPriceData(coin.symbol);
                  const lp = pd?.price || getLivePrice(coin.symbol);
                  const hasTick = Boolean(pd && pd.price > 0);
                  const chg = pd ? pd.change24h : 0;

                  return (
                    <div 
                      key={coin.symbol}
                      onClick={() => setCurrentScreen('scanner')}
                      className="bg-[#111827] border border-slate-800 p-3.5 rounded-2xl flex items-center justify-between cursor-pointer hover:bg-slate-800/50 transition-all"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-blue-600/10 border border-blue-500/20 flex items-center justify-center font-bold text-blue-400">
                          {coin.symbol[0]}
                        </div>
                        <div>
                          <div className="font-bold text-sm">{coin.symbol}/USDT</div>
                          <div className="text-xs text-[#94A3B8]">{coin.name} • Vol {pd?.volume24h || '--'}</div>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className={`font-bold text-sm font-mono flex items-center justify-end gap-1 ${lp <= 0 && hasFeedError ? 'text-rose-400 text-xs' : 'text-white'}`}>
                          <span>{lp > 0 ? `$${formatDynamicPrice(lp)}` : hasFeedError ? 'API Connection Error' : 'Fetching...'}</span>
                        </div>
                        <div className={`text-xs font-semibold ${!hasTick ? 'text-slate-400' : chg >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {hasTick ? `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%` : '--'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Active Top Signal Highlight */}
            <div>
              <div className="flex justify-between items-center mb-3">
                <h2 className="text-sm font-bold text-white uppercase tracking-wider">Top Live Signal</h2>
                <button onClick={() => setCurrentScreen('signals')} className="text-xs text-blue-400 hover:underline">View All ({syncedSignals.length})</button>
              </div>
              {topSignalCard ? (
                <div 
                  onClick={() => { setSelectedSignal(topSignalCard); setCurrentScreen('signal-detail'); }}
                  className="bg-gradient-to-r from-blue-950/40 to-[#111827] border border-blue-500/40 p-4 rounded-2xl cursor-pointer hover:border-blue-500 transition-all"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-base">{topSignalCard.pair}</span>
                      <span className={`text-xs px-2 py-0.5 rounded font-bold border ${
                        topSignalCard.type === 'BUY'
                          ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                          : 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                      }`}>
                        {topSignalCard.type}
                      </span>
                      <span className="bg-amber-500/20 text-amber-400 text-[10px] px-2 py-0.5 rounded font-bold">
                        {topSignalCard.timeframe}
                      </span>
                    </div>
                    <span className="text-xs text-emerald-400 font-semibold">{topSignalCard.confidenceScore}% Confluence</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs py-2 border-y border-slate-800 my-2">
                    <div>
                      <div className="text-[#94A3B8]">Entry Zone</div>
                      <div className="font-bold text-white">{topSignalCard.entryZone}</div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">Take Profit 1</div>
                      <div className="font-bold text-emerald-400">{topSignalCard.tp1}</div>
                    </div>
                    <div>
                      <div className="text-[#94A3B8]">Stop Loss</div>
                      <div className="font-bold text-rose-400">{topSignalCard.stopLoss}</div>
                    </div>
                  </div>
                  <div className="flex justify-between items-center text-xs text-[#94A3B8] pt-1">
                    <span>Exchange: {topSignalCard.exchange}</span>
                    <span className="text-blue-400 font-semibold flex items-center gap-1">Tap for Chart & Details →</span>
                  </div>
                </div>
              ) : (
                <div
                  onClick={() => setCurrentScreen('signals')}
                  className="bg-[#111827] border border-slate-800 p-4 rounded-2xl text-center text-xs text-[#94A3B8] cursor-pointer hover:border-blue-500/40"
                >
                  Scanning live 1H/4H Binance markets for ≥85% Institutional Confluence setups...
                </div>
              )}
            </div>
          </>
        );
      })()}

      {/* Settings Floating Action Button (FAB) constrained to mobile shell */}
      <div className="fixed bottom-20 left-1/2 -translate-x-1/2 w-full max-w-md px-4 flex justify-end pointer-events-none z-40">
        <button
          onClick={() => setCurrentScreen('settings')}
          className="pointer-events-auto w-12 h-12 rounded-2xl bg-gradient-to-tr from-cyan-500 to-blue-600 text-white flex items-center justify-center shadow-xl shadow-cyan-500/30 hover:scale-105 active:scale-95 transition-all border border-cyan-400/40 cursor-pointer group"
          title="Settings & Preferences"
        >
          <Sliders className="w-5 h-5 text-white group-hover:rotate-45 transition-transform" />
        </button>
      </div>
    </div>
  );
};
