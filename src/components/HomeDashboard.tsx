import React, { useEffect, useState } from 'react';
import { 
  Bell, BellRing, BellOff, Crown, Sparkles, Zap, BarChart3, Bot, PieChart, BookOpen, History,
  Activity, Search, Send, TrendingUp, TrendingDown, ShieldCheck, ArrowUpRight, Award, Headphones, Globe, Radio, Sliders, ChevronRight, Filter
} from 'lucide-react';
import { ScreenType, CryptoSignal } from '../types';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';
import { useAuth } from '../context/AuthContext';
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
    allTpHitSignals,
    allSlHitSignals,
    todayProfit10Signals,
    todayLoss10Signals,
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
        <PythonEngineStatusBadge />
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

      {/* Institutional Headline & Live Counter */}
      <div className="bg-gradient-to-r from-[#111827] to-slate-900 border border-blue-500/30 rounded-3xl p-5 mb-6 relative overflow-hidden shadow-xl">
        <div className="absolute -right-10 -bottom-10 w-32 h-32 bg-blue-600/10 rounded-full blur-2xl pointer-events-none" />
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 bg-emerald-400 rounded-full animate-pulse" />
            <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">Institutional Terminal</span>
          </div>
          <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-1 rounded-full border border-emerald-500/30 font-bold flex items-center gap-1">
            <Radio className="w-3 h-3 animate-pulse" /> LIVE
          </span>
        </div>

        <h1 className="text-xl font-black mb-2 tracking-tight">
          Monitoring Global Crypto Markets 24/7
        </h1>
        <p className="text-xs text-[#94A3B8] mb-4">
          Live public Binance WebSocket &amp; REST feed tracking real-time prices, order flow, and institutional signals.
        </p>

        {/* Live Counters */}
        <div className="grid grid-cols-4 gap-2 pt-3 border-t border-slate-800/80 text-center">
          <div>
            <div className="text-[10px] text-[#94A3B8]">Tracked</div>
            <div className="text-xs font-bold text-emerald-400">
              {Object.keys(prices).length > 0 ? `${Object.keys(prices).length} Pairs` : '--'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Signals</div>
            <div className="text-xs font-bold text-blue-400">{syncedSignals.length} Active</div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Feed</div>
            <div className={`text-xs font-bold ${pollError && !isConnected && !isWebSocketActive ? 'text-rose-400' : 'text-emerald-400'}`}>
              {isWebSocketActive ? 'WS LIVE' : isConnected ? 'REST LIVE' : pollError ? 'API ERROR' : 'SYNCING'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Bot</div>
            <div className="text-xs font-bold text-purple-400">24/7 LIVE</div>
          </div>
        </div>

        {pollError && !isConnected && !isWebSocketActive && (
          <div className="mt-3 bg-rose-500/15 border border-rose-500/40 rounded-2xl px-3 py-2 flex items-center justify-between text-xs text-rose-300">
            <span className="font-bold">API Connection Error</span>
            <button
              type="button"
              onClick={() => refetchNow()}
              className="px-2.5 py-1 bg-rose-500/25 hover:bg-rose-500/35 rounded-lg font-bold text-white cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* TP (Wins) & SL (Losses) Interactive Click-to-Filter Cards */}
        <div className="grid grid-cols-2 gap-2.5 mt-3.5 pt-3.5 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              setPortfolioFilter('tp');
              setCurrentScreen('portfolio');
            }}
            className="min-h-[44px] bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/35 hover:border-emerald-400/70 rounded-2xl p-3 text-left transition-all active:scale-[0.98] cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1">
                <Award className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>TP (Wins)</span>
              </span>
              <span className="flex items-center gap-0.5 text-[10px] text-emerald-400">
                <Filter className="w-3 h-3" />
                <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
              </span>
            </div>
            <div className="text-xl font-black text-emerald-400 font-mono tabular-nums leading-tight">
              {allTpHitSignals.length} {allTpHitSignals.length === 1 ? 'Trade' : 'Trades'}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Filter TP Hit in Portfolio →</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setPortfolioFilter('sl');
              setCurrentScreen('portfolio');
            }}
            className="min-h-[44px] bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/35 hover:border-rose-400/70 rounded-2xl p-3 text-left transition-all active:scale-[0.98] cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1">
                <Activity className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span>SL (Losses)</span>
              </span>
              <span className="flex items-center gap-0.5 text-[10px] text-rose-400">
                <Filter className="w-3 h-3" />
                <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
              </span>
            </div>
            <div className="text-xl font-black text-rose-400 font-mono tabular-nums leading-tight">
              {allSlHitSignals.length} {allSlHitSignals.length === 1 ? 'Trade' : 'Trades'}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Filter SL Hit in Portfolio →</div>
          </button>
        </div>

        {/* Today 10%+ Profit / Loss Clickable Counters */}
        <div className="grid grid-cols-2 gap-2.5 mt-2.5">
          <button
            type="button"
            onClick={() => {
              setPortfolioFilter('profit10');
              setCurrentScreen('portfolio');
            }}
            className="min-h-[44px] bg-[#0B121A] hover:bg-emerald-500/10 border border-slate-800 hover:border-emerald-400/50 rounded-2xl p-3 text-left transition-all active:scale-[0.98] cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
                <span>Today 10%+ Profit</span>
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform shrink-0" />
            </div>
            <div className="text-lg font-black text-emerald-400 font-mono tabular-nums leading-tight">
              {todayProfit10Signals.length} {todayProfit10Signals.length === 1 ? 'Coin' : 'Coins'}
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">View in Portfolio →</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setPortfolioFilter('loss10');
              setCurrentScreen('portfolio');
            }}
            className="min-h-[44px] bg-[#0B121A] hover:bg-rose-500/10 border border-slate-800 hover:border-rose-400/50 rounded-2xl p-3 text-left transition-all active:scale-[0.98] cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1">
                <TrendingDown className="w-3.5 h-3.5 text-rose-400" />
                <span>Today 10%+ Loss</span>
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 text-rose-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform shrink-0" />
            </div>
            <div className="text-lg font-black text-rose-400 font-mono tabular-nums leading-tight">
              {todayLoss10Signals.length} {todayLoss10Signals.length === 1 ? 'Coin' : 'Coins'}
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">View in Portfolio →</div>
          </button>
        </div>
      </div>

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
