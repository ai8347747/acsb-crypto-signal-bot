import React, { useState, useMemo } from 'react';
import {
  User,
  Crown,
  Award,
  Settings,
  ShieldCheck,
  LogOut,
  ChevronRight,
  Send,
  Headphones,
  Key,
  Loader2,
  AlertCircle,
  LogIn,
  History,
  Database,
  Download,
  CheckCircle2
} from 'lucide-react';
import { ScreenType } from '../types';
import { useAuth } from '../context/AuthContext';
import { useSignalSync } from '../context/SignalSyncContext';
import { PWAInstallButton } from './PWAInstallButton';
import { classifyTradeOutcome, computeDecidedWinRatePct } from '../utils/tradeOutcome';
import {
  fetchBackupStatus,
  downloadFullBackup,
  type PermanentBackupStatus
} from '../services/permanentPersistence';

interface ProfileProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

function getInitials(name: string, email: string | null): string {
  const source = name.trim() || email || 'AC';
  const parts = source.split(/[\s.@_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export const ProfileScreen: React.FC<ProfileProps> = ({ setCurrentScreen }) => {
  const { user, isGuest, logout } = useAuth();
  const { syncedSignals, closedSignals, getLivePrice } = useSignalSync();
  const [loggingOut, setLoggingOut] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<PermanentBackupStatus | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'json' | 'csv' | null>(null);
  const [exportToast, setExportToast] = useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    fetchBackupStatus().then((st) => {
      if (active) setBackupStatus(st);
    });
    return () => {
      active = false;
    };
  }, [syncedSignals.length, closedSignals.length]);

  const handleExportBackup = async (format: 'json' | 'csv') => {
    setExportingFormat(format);
    setExportToast(null);
    try {
      const res = await downloadFullBackup(format);
      if (res.ok) {
        setExportToast(
          res.source === 'server'
            ? `Saved ${res.filename}`
            : `Saved ${res.filename} (offline cache)`
        );
      }
    } catch {
      setErrorMsg('Failed to export backup. Please try again.');
    } finally {
      setExportingFormat(null);
      setTimeout(() => setExportToast(null), 4000);
    }
  };

  const displayName = user
    ? user.displayName || user.email?.split('@')[0] || 'ACSB Trader'
    : 'Guest Trader';
  const emailDisplay = user
    ? user.email || 'Authenticated User'
    : isGuest
    ? 'Guest Live Session • Public Feed'
    : 'Not signed in';
  const shortUid = user ? `ID: #${user.uid.slice(0, 6).toUpperCase()}` : 'Live Session';
  const initials = getInitials(displayName, user?.email ?? null);
  const isGoogleUser = Boolean(user?.providerData.some((p) => p.providerId === 'google.com'));

  const liveStats = useMemo(() => {
    const merged = new Map<string, (typeof syncedSignals)[number]>();
    syncedSignals.forEach(s => merged.set(s.id, s));
    closedSignals.forEach(s => {
      if (!merged.has(s.id)) merged.set(s.id, s);
    });
    const all = Array.from(merged.values());
    if (all.length === 0) {
      return { totalCount: 0, winRateLabel: '--', netPnlLabel: '$0.00', isPositive: true };
    }

    const summary = computeDecidedWinRatePct(all);
    let totalPnlUsd = 0;

    all.forEach(sig => {
      const outcome = classifyTradeOutcome(sig);
      const live = getLivePrice(sig.symbol);
      const isLong = sig.direction === 'LONG';
      let roiPct = 0;

      if (outcome.isTenPercentWin || outcome.isBreakevenSmall || outcome.isStrictLoss) {
        roiPct = outcome.displayRoiPct;
      } else if (live > 0 && sig.entryPrice > 0) {
        roiPct = ((isLong ? live - sig.entryPrice : sig.entryPrice - live) / sig.entryPrice) * 100 * (sig.leverageNum || 20);
      } else {
        roiPct = outcome.displayRoiPct;
      }

      totalPnlUsd += (sig.margin * roiPct) / 100;
    });

    return {
      totalCount: all.length,
      winRateLabel: summary.decided > 0 ? `${summary.winRatePct.toFixed(1)}%` : '--',
      netPnlLabel: `${totalPnlUsd >= 0 ? '+' : '-'}$${Math.abs(totalPnlUsd).toFixed(2)}`,
      isPositive: totalPnlUsd >= 0
    };
  }, [syncedSignals, closedSignals, getLivePrice]);

  const handleLogout = async () => {
    setErrorMsg(null);
    setLoggingOut(true);
    try {
      await logout();
      setCurrentScreen('login');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log out. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <User className="w-6 h-6 text-blue-400" /> Trader Profile
          </h1>
          <p className="text-xs text-[#94A3B8]">Account credentials &amp; live signal stats</p>
        </div>
        <button
          type="button"
          onClick={() => setCurrentScreen('settings')}
          className="p-2.5 bg-[#111827] border border-slate-800 rounded-xl text-[#94A3B8] hover:text-white cursor-pointer"
        >
          <Settings className="w-5 h-5" />
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mb-4 p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/40 text-rose-300 text-xs flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* User Card */}
      <div className="bg-gradient-to-r from-[#111827] to-slate-900 border border-blue-500/30 p-5 rounded-3xl mb-6 shadow-xl flex items-center gap-4">
        <div className="w-16 h-16 shrink-0 rounded-2xl bg-gradient-to-tr from-blue-600 to-emerald-400 p-[2px]">
          {user?.photoURL ? (
            <img
              src={user.photoURL}
              alt={displayName}
              referrerPolicy="no-referrer"
              className="w-full h-full rounded-[14px] object-cover bg-[#111827]"
            />
          ) : (
            <div className="w-full h-full bg-[#111827] rounded-[14px] flex items-center justify-center font-black text-xl text-emerald-400">
              {initials}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-extrabold text-base truncate">{displayName}</span>
            <span className="bg-amber-400 text-slate-950 font-black text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1 shrink-0">
              <Crown className="w-3 h-3" /> {user ? 'VIP PRO' : 'LIVE'}
            </span>
          </div>
          <div className="text-xs text-[#94A3B8] mt-0.5 truncate">
            {emailDisplay} • {shortUid}
          </div>
          <div className="text-[10px] text-emerald-400 font-semibold mt-1 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span>
              {user
                ? isGoogleUser
                  ? 'Google Account Connected'
                  : user.emailVerified
                  ? 'Firebase Email Verified'
                  : 'Firebase Account Active'
                : 'Public Live Feed Access'}
            </span>
          </div>
        </div>
      </div>

      {/* Real Live Signal Stats Row */}
      <div className="grid grid-cols-3 gap-2 mb-6">
        <div className="bg-[#111827] p-3 rounded-2xl border border-slate-800 text-center">
          <div className="text-[10px] text-[#94A3B8]">Live Win Rate</div>
          <div className="text-sm font-bold text-emerald-400 mt-1">{liveStats.winRateLabel}</div>
        </div>
        <div className="bg-[#111827] p-3 rounded-2xl border border-slate-800 text-center">
          <div className="text-[10px] text-[#94A3B8]">Bot Net PnL</div>
          <div className={`text-sm font-bold mt-1 ${liveStats.isPositive ? 'text-blue-400' : 'text-rose-400'}`}>
            {liveStats.netPnlLabel}
          </div>
        </div>
        <div className="bg-[#111827] p-3 rounded-2xl border border-slate-800 text-center">
          <div className="text-[10px] text-[#94A3B8]">Tracked Signals</div>
          <div className="text-sm font-bold text-amber-400 mt-1">{liveStats.totalCount}</div>
        </div>
      </div>

      {/* Install Mobile App (PWA) */}
      <div className="mb-4">
        <PWAInstallButton variant="card" />
      </div>

      {/* Permanent Append-Only Backup & Manual Export */}
      <div className="mb-6 bg-[#111827] border border-slate-800 rounded-2xl p-4">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 shrink-0 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
              <Database className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-bold text-sm text-white truncate">Permanent Data Backup</div>
              <div className="text-[11px] text-[#94A3B8] truncate">
                {backupStatus
                  ? `${backupStatus.uniqueSignals} signals • ${backupStatus.uniqueTrades} trades`
                  : 'Loading append-only archive...'}
              </div>
            </div>
          </div>
          <span className="text-[10px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-md shrink-0">
            APPEND-ONLY
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleExportBackup('json')}
            disabled={exportingFormat !== null}
            className="py-2.5 px-3 bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/30 text-blue-300 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 transition-all"
          >
            {exportingFormat === 'json' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportBackup('csv')}
            disabled={exportingFormat !== null}
            className="py-2.5 px-3 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 transition-all"
          >
            {exportingFormat === 'csv' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Export CSV</span>
          </button>
        </div>

        {exportToast && (
          <div className="mt-2.5 text-[11px] text-emerald-400 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{exportToast}</span>
          </div>
        )}
        {backupStatus?.offlineCached && backupStatus.offlineCached.queuedWrites > 0 && (
          <div className="mt-2 text-[10px] text-amber-400">
            {backupStatus.offlineCached.queuedWrites} offline write(s) queued for Firestore sync on reconnect.
          </div>
        )}
      </div>

      {/* Menu options */}
      <div className="space-y-2 mb-6">
        {[
          { label: 'Exchange API Keys (Binance / Bybit)', icon: Key, screen: 'settings' as ScreenType },
          { label: 'Signal History & Calendar', icon: History, screen: 'history' as ScreenType },
          { label: 'Telegram Bot & Channel', icon: Send, screen: 'telegram' as ScreenType },
          { label: 'Live Performance Rankings', icon: Award, screen: 'leaderboard' as ScreenType },
          { label: 'Support Center & FAQs', icon: Headphones, screen: 'support' as ScreenType },
          { label: 'Settings & Security', icon: Settings, screen: 'settings' as ScreenType },
        ].map((item, i) => {
          const Icon = item.icon;
          return (
            <button
              key={i}
              type="button"
              onClick={() => setCurrentScreen(item.screen)}
              className="w-full bg-[#111827] border border-slate-800 hover:border-slate-700 p-4 rounded-2xl flex items-center justify-between text-left transition-all cursor-pointer"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-blue-600/10 border border-blue-500/20 flex items-center justify-center text-blue-400">
                  <Icon className="w-4 h-4" />
                </div>
                <span className="font-bold text-sm">{item.label}</span>
              </div>
              <ChevronRight className="w-4 h-4 text-[#94A3B8]" />
            </button>
          );
        })}
      </div>

      {user ? (
        <button
          type="button"
          onClick={handleLogout}
          disabled={loggingOut}
          className="w-full py-4 bg-rose-500/10 border border-rose-500/30 text-rose-400 font-bold rounded-2xl flex items-center justify-center gap-2 cursor-pointer hover:bg-rose-500/20 disabled:opacity-60 transition-all"
        >
          {loggingOut ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Logging Out...</span>
            </>
          ) : (
            <>
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </>
          )}
        </button>
      ) : (
        <button
          type="button"
          onClick={handleLogout}
          className="w-full py-4 bg-blue-600/15 border border-blue-500/30 text-blue-400 font-bold rounded-2xl flex items-center justify-center gap-2 cursor-pointer hover:bg-blue-600/25 transition-all"
        >
          <LogIn className="w-4 h-4" />
          <span>Sign In / Switch Account</span>
        </button>
      )}
    </div>
  );
};
