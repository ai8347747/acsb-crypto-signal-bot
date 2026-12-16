import React, { useEffect, useState } from 'react';
import {
  Bell,
  BellRing,
  Zap,
  TrendingUp,
  ShieldAlert,
  ArrowLeft,
  Plus,
  Trash2,
  CheckCheck,
  Send
} from 'lucide-react';
import { ScreenType } from '../types';
import {
  AppNotificationRecord,
  PriceAlertRule,
  getNotificationHistory,
  markAllNotificationsRead,
  isPushNotificationsEnabled,
  setPushNotificationsEnabled,
  getNotificationPermissionState,
  requestNotificationPermissionAndRegisterFcm,
  sendTestMobileNotification,
  getPriceAlerts,
  savePriceAlerts,
  getSavedFcmToken,
  saveFcmTokenToFirestore
} from '../services/notifications';
import { useSignalSync, formatDynamicPrice } from '../context/SignalSyncContext';

interface NotifProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

const ALERT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT'];

export const NotificationsScreen: React.FC<NotifProps> = ({ setCurrentScreen }) => {
  const { getLivePrice } = useSignalSync();
  const [history, setHistory] = useState<AppNotificationRecord[]>(() => getNotificationHistory());
  const [pushEnabled, setPushEnabled] = useState<boolean>(() => isPushNotificationsEnabled());
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Price Alerts builder
  const [priceAlerts, setPriceAlerts] = useState<PriceAlertRule[]>(() => getPriceAlerts());
  const [alertSymbol, setAlertSymbol] = useState<string>('BTCUSDT');
  const [alertCondition, setAlertCondition] = useState<'above' | 'below'>('above');
  const [alertPriceInput, setAlertPriceInput] = useState<string>('');

  useEffect(() => {
    markAllNotificationsRead();
    const refresh = () => {
      setHistory(getNotificationHistory());
      setPushEnabled(isPushNotificationsEnabled());
      setPermission(getNotificationPermissionState());
      setPriceAlerts(getPriceAlerts());
    };
    window.addEventListener('acsb-notification-added', refresh);
    window.addEventListener('acsb-push-pref-changed', refresh);
    window.addEventListener('acsb-price-alerts-changed', refresh);
    return () => {
      window.removeEventListener('acsb-notification-added', refresh);
      window.removeEventListener('acsb-push-pref-changed', refresh);
      window.removeEventListener('acsb-price-alerts-changed', refresh);
    };
  }, []);

  const handleTogglePush = async () => {
    if (!pushEnabled || permission !== 'granted') {
      const res = await requestNotificationPermissionAndRegisterFcm(undefined, {
        forceSyncFirestore: true
      });
      setPermission(res.permission);
      setPushEnabled(res.permission === 'granted');
      setStatusMessage(res.message);
    } else {
      setPushNotificationsEnabled(false);
      setPushEnabled(false);
      const existingToken = getSavedFcmToken();
      if (existingToken) {
        void saveFcmTokenToFirestore(existingToken, { force: true, enabled: false });
      }
      setStatusMessage('Mobile push alerts paused.');
    }
  };

  const handleTestNotification = async () => {
    const res = await sendTestMobileNotification();
    setPermission(res.permission);
    setStatusMessage(
      res.ok
        ? 'Test notification delivered to your device!'
        : res.error || 'Could not trigger test notification.'
    );
  };

  const handleCreatePriceAlert = (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = parseFloat(alertPriceInput);
    if (!Number.isFinite(numeric) || numeric <= 0) return;

    const pair = alertSymbol.endsWith('USDT')
      ? `${alertSymbol.slice(0, -4)}/USDT`
      : alertSymbol;

    const nextRule: PriceAlertRule = {
      id: `pa-${Date.now()}`,
      symbol: alertSymbol,
      pair,
      condition: alertCondition,
      targetPrice: numeric,
      triggered: false,
      createdAt: Date.now()
    };

    const next = [nextRule, ...priceAlerts];
    savePriceAlerts(next);
    setPriceAlerts(next);
    setAlertPriceInput('');
    setStatusMessage(`Price alert added: ${pair} ${alertCondition} $${formatDynamicPrice(numeric)}`);
  };

  const handleDeletePriceAlert = (id: string) => {
    const next = priceAlerts.filter((a) => a.id !== id);
    savePriceAlerts(next);
    setPriceAlerts(next);
  };

  const currentLive = getLivePrice(alertSymbol);

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-10 h-10 rounded-2xl bg-[#111827] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <Bell className="w-5 h-5 text-emerald-400" /> Notifications
            </h1>
            <p className="text-xs text-[#94A3B8]">Real-time trade, whale & price alerts</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setCurrentScreen('settings')}
          className="text-xs font-semibold text-blue-400 bg-[#111827] border border-slate-800 px-3 py-2 rounded-xl cursor-pointer"
        >
          Settings
        </button>
      </div>

      {/* Enable Push Alerts Card */}
      <div className="bg-[#111827] border border-blue-500/30 p-4 rounded-3xl mb-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <BellRing className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <div className="text-sm font-bold">Enable Push Alerts</div>
              <div className="text-[11px] text-[#94A3B8]">
                Status:{' '}
                <span
                  className={
                    permission === 'granted' && pushEnabled
                      ? 'text-emerald-400 font-semibold'
                      : permission === 'denied'
                      ? 'text-rose-400 font-semibold'
                      : 'text-amber-400 font-semibold'
                  }
                >
                  {permission === 'granted'
                    ? pushEnabled
                      ? 'Active'
                      : 'Muted'
                    : permission === 'denied'
                    ? 'Blocked in Browser'
                    : permission === 'unsupported'
                    ? 'Unsupported'
                    : 'Permission Required'}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleTogglePush}
            className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center ${
              pushEnabled && permission === 'granted'
                ? 'bg-emerald-500 justify-end'
                : 'bg-slate-700 justify-start'
            }`}
          >
            <div className="w-5 h-5 rounded-full bg-white shadow-md" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleTestNotification}
          className="w-full py-2.5 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 font-bold text-xs rounded-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Test Mobile Notification</span>
        </button>

        {statusMessage && (
          <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2">
            {statusMessage}
          </div>
        )}
      </div>

      {/* Custom Price Alert Creator */}
      <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl mb-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8]">
            Custom Price Alerts
          </h2>
          {currentLive > 0 && (
            <span className="text-[11px] text-emerald-400 font-mono">
              Live: ${formatDynamicPrice(currentLive)}
            </span>
          )}
        </div>

        <form onSubmit={handleCreatePriceAlert} className="grid grid-cols-12 gap-2 mb-3">
          <select
            value={alertSymbol}
            onChange={(e) => setAlertSymbol(e.target.value)}
            className="col-span-4 bg-[#0B0E14] border border-slate-800 rounded-xl px-2 py-2.5 text-xs text-white outline-none"
          >
            {ALERT_SYMBOLS.map((sym) => (
              <option key={sym} value={sym}>
                {sym.replace('USDT', '')}/USDT
              </option>
            ))}
          </select>
          <select
            value={alertCondition}
            onChange={(e) => setAlertCondition(e.target.value as 'above' | 'below')}
            className="col-span-3 bg-[#0B0E14] border border-slate-800 rounded-xl px-2 py-2.5 text-xs text-white outline-none"
          >
            <option value="above">Above</option>
            <option value="below">Below</option>
          </select>
          <input
            type="number"
            step="any"
            value={alertPriceInput}
            onChange={(e) => setAlertPriceInput(e.target.value)}
            placeholder="Target $"
            required
            className="col-span-3 bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl px-2.5 py-2.5 text-xs text-white outline-none font-mono"
          />
          <button
            type="submit"
            className="col-span-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black rounded-xl flex items-center justify-center cursor-pointer"
            title="Add Price Alert"
          >
            <Plus className="w-4 h-4" />
          </button>
        </form>

        {priceAlerts.length > 0 && (
          <div className="space-y-1.5">
            {priceAlerts.map((rule) => (
              <div
                key={rule.id}
                className="flex items-center justify-between bg-[#0B0E14] border border-slate-800 px-3 py-2 rounded-xl text-xs"
              >
                <div>
                  <span className="font-bold text-white">{rule.pair}</span>{' '}
                  <span className="text-[#94A3B8]">
                    {rule.condition} ${formatDynamicPrice(rule.targetPrice)}
                  </span>
                  {rule.triggered && (
                    <span className="ml-2 text-[10px] text-emerald-400 font-bold">Triggered</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDeletePriceAlert(rule.id)}
                  className="text-rose-400 hover:text-rose-300 p-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Notification Feed */}
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8]">
          Recent System Alerts
        </h2>
        <span className="text-[11px] text-[#94A3B8] flex items-center gap-1">
          <CheckCheck className="w-3.5 h-3.5 text-emerald-400" /> Live Feed
        </span>
      </div>

      <div className="space-y-3">
        {history.length === 0 ? (
          <div className="bg-[#111827] border border-slate-800 p-6 rounded-3xl text-center text-xs text-[#94A3B8]">
            No alerts triggered yet. Tap <strong className="text-white">Test Mobile Notification</strong> above or wait for new signals, TP/SL hits, whale volatility, or daily market summaries.
          </div>
        ) : (
          history.map((n) => (
            <div key={n.id} className="bg-[#111827] border border-slate-800 p-4 rounded-3xl flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                  n.category === 'tp' || n.category === 'test'
                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    : n.category === 'sl'
                    ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                    : n.category === 'signal'
                    ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                    : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                }`}
              >
                {n.category === 'sl' ? (
                  <ShieldAlert className="w-5 h-5" />
                ) : n.category === 'whale' || n.category === 'summary' ? (
                  <TrendingUp className="w-5 h-5" />
                ) : (
                  <Zap className="w-5 h-5" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex justify-between items-center gap-2 mb-1">
                  <span className="font-extrabold text-sm truncate">{n.title}</span>
                  <span className="text-[10px] text-[#94A3B8] shrink-0">
                    {new Date(n.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">{n.body}</p>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
