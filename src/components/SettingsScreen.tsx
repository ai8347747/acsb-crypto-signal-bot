import React, { useState, useEffect } from 'react';
import { 
  Settings, ShieldCheck, Lock, Bell, BellRing, Send, Globe, Moon, 
  CheckCircle2, ArrowLeft, Key, Eye, EyeOff, Radio, RefreshCw, AlertTriangle, Copy, Check, Sparkles
} from 'lucide-react';
import { ScreenType } from '../types';
import {
  NotificationPreferences,
  isPushNotificationsEnabled,
  setPushNotificationsEnabled,
  getNotificationPermissionState,
  requestNotificationPermissionAndRegisterFcm,
  sendTestMobileNotification,
  getSavedVapidKey,
  setSavedVapidKey,
  isValidVapidKey,
  getSavedFcmToken,
  saveFcmTokenToFirestore,
  getNotificationPreferences,
  setNotificationPreferences,
  speakAlertText
} from '../services/notifications';

interface SettingsProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const SettingsScreen: React.FC<SettingsProps> = ({ setCurrentScreen }) => {
  const [twoFa, setTwoFa] = useState<boolean>(() => localStorage.getItem('acsb_two_fa') !== 'false');
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences>(() => getNotificationPreferences());
  const [pushNotif, setPushNotif] = useState<boolean>(() => isPushNotificationsEnabled());
  const [permState, setPermState] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [vapidKeyInput, setVapidKeyInput] = useState<string>(() => getSavedVapidKey());
  const [fcmToken, setFcmToken] = useState<string | null>(() => getSavedFcmToken());
  const [notifFeedback, setNotifFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingNotif, setTestingNotif] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const syncNotifs = () => {
      setNotifPrefs(getNotificationPreferences());
      setPushNotif(isPushNotificationsEnabled());
      setPermState(getNotificationPermissionState());
      setFcmToken(getSavedFcmToken());
    };
    window.addEventListener('acsb-push-pref-changed', syncNotifs);
    return () => window.removeEventListener('acsb-push-pref-changed', syncNotifs);
  }, []);

  const [activeLlm, setActiveLlm] = useState<string>(() => localStorage.getItem('acsb_active_llm') || 'groq');
  const [voiceAlertsEnabled, setVoiceAlertsEnabled] = useState<boolean>(
    () => localStorage.getItem('acsb_voice_alerts_enabled') !== 'false'
  );

  const handleTogglePushAlerts = async () => {
    setNotifFeedback(null);
    if (!pushNotif || permState !== 'granted') {
      const res = await requestNotificationPermissionAndRegisterFcm(vapidKeyInput, {
        forceSyncFirestore: true
      });
      setPermState(res.permission);
      if (res.permission === 'granted') {
        setPushNotif(true);
        setPushNotificationsEnabled(true);
        if (res.fcmToken) setFcmToken(res.fcmToken);
        setNotifFeedback({ ok: res.firestoreSaved ?? true, text: res.message });
      } else {
        setPushNotif(false);
        setPushNotificationsEnabled(false);
        setNotifFeedback({ ok: false, text: res.message });
      }
    } else {
      setPushNotif(false);
      setPushNotificationsEnabled(false);
      const existingToken = getSavedFcmToken();
      if (existingToken) {
        void saveFcmTokenToFirestore(existingToken, { force: true, enabled: false });
      }
      setNotifFeedback({ ok: true, text: 'Push alerts paused on this device.' });
    }
  };

  const handleSaveVapidAndRegister = async () => {
    setNotifFeedback(null);
    setSavedVapidKey(vapidKeyInput);
    const res = await requestNotificationPermissionAndRegisterFcm(vapidKeyInput, {
      forceSyncFirestore: true
    });
    setPermState(res.permission);
    if (res.fcmToken) setFcmToken(res.fcmToken);
    setNotifFeedback({ ok: res.permission === 'granted' && (res.firestoreSaved ?? true), text: res.message });
  };

  const handleTestMobileNotification = async () => {
    setTestingNotif(true);
    setNotifFeedback(null);
    try {
      const res = await sendTestMobileNotification();
      setPermState(res.permission);
      if (res.ok) {
        setPushNotif(true);
        setPushNotificationsEnabled(true);
        setNotifFeedback({
          ok: true,
          text: `Mobile notification sent via ${res.via === 'service-worker' ? 'Service Worker' : 'Browser Notification'}!`
        });
      } else {
        setNotifFeedback({ ok: false, text: res.error || 'Notification permission required.' });
      }
    } finally {
      setTestingNotif(false);
    }
  };

  const handleCopyFcmToken = async () => {
    if (!fcmToken) return;
    try {
      await navigator.clipboard.writeText(fcmToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleGeneralSave = () => {
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Header with Back Button */}
      <div className="flex items-center justify-between mb-4 z-10 relative">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setCurrentScreen('profile')}
            className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer transition-colors"
            title="Back to Profile"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl font-black tracking-tight text-white flex items-center gap-2">
              <Settings className="w-5 h-5 text-slate-400" /> App Settings
            </h1>
            <p className="text-xs text-[#94A3B8]">Exchange API, security & trading preferences</p>
          </div>
        </div>
      </div>

      {saved && (
        <div className="bg-emerald-500/15 border border-emerald-500/40 p-3 rounded-2xl mb-4 text-xs text-emerald-400 flex items-center gap-2 z-10 relative font-bold">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>Settings saved successfully!</span>
        </div>
      )}

      <div className="space-y-4 z-10 relative">
        {/* Notification Settings / Push & Mobile Alerts */}
        <div className="bg-[#131722]/95 border border-emerald-500/40 p-4 rounded-3xl shadow-xl backdrop-blur-md space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-extrabold text-white">Push & Mobile Alerts</h2>
            </div>
            <span
              className={`text-[10px] px-2.5 py-0.5 rounded-full font-bold border ${
                permState === 'granted'
                  ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                  : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
              }`}
            >
              {permState === 'granted' ? 'Permission Granted' : 'Permission Required'}
            </span>
          </div>

          <p className="text-xs text-[#94A3B8]">
            Configure which events trigger native Android status bar notifications with vibration and sound.
          </p>

          <div className="space-y-2 bg-[#0B0E14] border border-slate-800 p-3.5 rounded-2xl">
            {[
              { key: 'newSignal' as const, label: 'New Signal Generated (BUY / SELL)' },
              { key: 'entryHit' as const, label: 'Entry Point Hit' },
              { key: 'tpHit' as const, label: 'Target Hit (+12.0% Net ROI)' },
              { key: 'slHit' as const, label: 'Stop Loss (SL) Hit' },
              { key: 'whaleAlerts' as const, label: 'Whale & High-Volatility Scanner Alerts' },
              { key: 'priceSummary' as const, label: 'Price Alerts & Daily Market Summary' }
            ].map((item) => {
              const isChecked = notifPrefs[item.key];
              return (
                <label
                  key={item.key}
                  className="flex items-center justify-between py-1.5 cursor-pointer text-xs"
                >
                  <span className="text-slate-300 font-medium">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={async (e) => {
                      const val = e.target.checked;
                      const next = { ...notifPrefs, [item.key]: val };
                      setNotifPrefs(next);
                      setNotificationPreferences(next);
                      const anyEnabled = Object.values(next).some(Boolean);
                      setPushNotif(anyEnabled);

                      if (val && permState !== 'granted') {
                        const res = await requestNotificationPermissionAndRegisterFcm(vapidKeyInput, {
                          forceSyncFirestore: true
                        });
                        setPermState(res.permission);
                        if (res.fcmToken) setFcmToken(res.fcmToken);
                        if (res.permission === 'granted') {
                          setNotificationPreferences(next);
                          setNotifPrefs(next);
                        }
                      } else {
                        const existingToken = getSavedFcmToken();
                        if (existingToken) {
                          void saveFcmTokenToFirestore(existingToken, { force: true, enabled: anyEnabled });
                        }
                      }
                    }}
                    className="w-4 h-4 rounded bg-[#111827] border-slate-700 text-emerald-500 focus:ring-0 cursor-pointer"
                  />
                </label>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleTestMobileNotification}
            disabled={testingNotif}
            className="w-full py-3 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold rounded-2xl text-xs shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60"
          >
            <Bell className="w-4 h-4" />
            <span>{testingNotif ? 'Sending Notification...' : 'Send Test Mobile Notification'}</span>
          </button>

          {notifFeedback && (
            <div
              className={`text-xs rounded-2xl p-3 border flex items-start gap-2 ${
                notifFeedback.ok
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              {notifFeedback.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{notifFeedback.text}</span>
            </div>
          )}

          {/* Firebase Cloud Messaging VAPID Key Setup */}
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <label className="text-[11px] font-semibold text-slate-300 block">
              Firebase Cloud Messaging (FCM) Web Push VAPID Key
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={vapidKeyInput}
                onChange={(e) => setVapidKeyInput(e.target.value)}
                placeholder="FCM VAPID Key"
                className="flex-1 bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl px-3 py-2 text-xs text-white outline-none font-mono"
              />
              <button
                type="button"
                onClick={handleSaveVapidAndRegister}
                className="px-3 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl cursor-pointer shrink-0"
              >
                Save
              </button>
            </div>
            {fcmToken && (
              <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] text-emerald-400 font-bold">FCM Device Token Active</div>
                  <div className="text-[10px] text-[#94A3B8] font-mono truncate">{fcmToken}</div>
                </div>
                <button
                  type="button"
                  onClick={handleCopyFcmToken}
                  className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white cursor-pointer shrink-0"
                  title="Copy FCM Token"
                >
                  {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Exchange API & Auto-Trading moved to dedicated Auto-Trading tab */}
        <div className="bg-[#131722] border border-slate-800 p-4 rounded-2xl flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Key className="w-4 h-4 text-blue-400 shrink-0" />
              <h2 className="text-sm font-bold text-white truncate">Auto-Trading & Exchanges</h2>
            </div>
            <p className="text-xs text-[#94A3B8] mt-1">
              Manage Binance, Bybit, OKX, Bitget & Gate.io keys and custom margin per trade.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCurrentScreen('autotrade')}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open Tab
          </button>
        </div>

        {/* NEW SECTION: Multi-LLM Fallback Router & Free AI Agents */}
        <div className="bg-[#131722]/95 border border-purple-500/40 p-4 rounded-3xl shadow-xl backdrop-blur-md space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-400" />
              <h2 className="text-sm font-extrabold text-white">Multi-LLM Fallback Router & AI Agents</h2>
            </div>
            <span className="text-[10px] bg-purple-500/20 text-purple-300 border border-purple-500/30 px-2 py-0.5 rounded-full font-bold">
              100% FREE API ROUTER
            </span>
          </div>

          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Configure free API keys for Groq, Gemini Flash, and OpenRouter (:free) so your multi-agent trading system never hits rate limits.
          </p>

          {/* Active Model Selector */}
          <div>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1.5">Primary Active LLM Provider</label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { id: 'groq', name: 'Groq (Llama 3.3)' },
                { id: 'gemini', name: 'Gemini Flash' },
                { id: 'openrouter', name: 'OpenRouter (:free)' },
                { id: 'pollinations', name: 'Pollinations.ai (Zero-Key)' }
              ].map(model => (
                <button
                  key={model.id}
                  type="button"
                  onClick={() => {
                    localStorage.setItem('acsb_active_llm', model.id);
                    setActiveLlm(model.id);
                    setSaved(true);
                    setTimeout(() => setSaved(false), 2000);
                  }}
                  className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                    activeLlm === model.id
                      ? 'bg-purple-600 text-white shadow-lg shadow-purple-600/30'
                      : 'bg-[#0B0E14] border border-slate-800 text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {model.name}
                </button>
              ))}
            </div>
          </div>

          {/* API Key Inputs */}
          <div className="space-y-3 pt-2">
            <div>
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">Groq API Key (Llama 3.3 70B)</label>
              <input
                type="password"
                defaultValue={localStorage.getItem('acsb_groq_key') || ''}
                onChange={(e) => localStorage.setItem('acsb_groq_key', e.target.value)}
                placeholder="gsk_..."
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-purple-500 rounded-xl p-3 text-xs text-white outline-none font-mono placeholder:text-slate-600"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">Gemini Flash API Key</label>
              <input
                type="password"
                defaultValue={localStorage.getItem('acsb_gemini_key') || ''}
                onChange={(e) => localStorage.setItem('acsb_gemini_key', e.target.value)}
                placeholder="AIza..."
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-purple-500 rounded-xl p-3 text-xs text-white outline-none font-mono placeholder:text-slate-600"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">OpenRouter Free API Key</label>
              <input
                type="password"
                defaultValue={localStorage.getItem('acsb_openrouter_key') || ''}
                onChange={(e) => localStorage.setItem('acsb_openrouter_key', e.target.value)}
                placeholder="sk-or-v1-..."
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-purple-500 rounded-xl p-3 text-xs text-white outline-none font-mono placeholder:text-slate-600"
              />
            </div>
          </div>

          {/* 16 Autonomous AI Agents Status Toggles */}
          <div className="pt-2 border-t border-slate-800 space-y-3">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-purple-300">Autonomous AI Agents (16 Active)</h3>
            
            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">1. Confluence Validator Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Cross-checks Order Blocks, RSI, Funding Rate & OI</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">2. News & FUD Guard Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Scans live CryptoPanic/RSS feeds & triggers volatility banners</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">3. Smart Risk & Leverage Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Calculates exact position size & ATR-based stop-loss</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">4. Multi-LLM Fallback Router</div>
                <div className="text-[10px] text-[#94A3B8]">Auto-switches to backup free API if rate limit is reached</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">5. Whale & Spoofing Detector Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Analyzes orderbook bid/ask imbalances & fakeouts</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">6. Macro Economic Calendar Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Tracks CPI, FOMC, NFP with live volatility countdowns</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">7. Portfolio Correlation & Hedge Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Alerts when portfolio is over-exposed to one direction</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">8. Strategy Backtest & Win-Rate Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Computes historical win-rate & profit factor for setups</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">9. Liquidity & Stop-Hunt Predictor Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Identifies stop-loss clusters and alerts after liquidity sweeps</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">10. Session & Killzone Timing Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Tracks Asian, London, and NY market opens with volatility advice</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">11. Smart DCA & Dip-Buyer Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Calculates optimal staggered buy zones during market dips</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">12. Overtrading & Psychology Guard Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Warns users when taking high leverage or consecutive losses</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">13. Rug-Pull & Token Security Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Scans token contracts for honeypot risks and buy/sell taxes</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">14. Cross-Exchange Arbitrage Hunter Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Compares live prices across Binance, Bybit, OKX & Bitget (&gt;0.4%)</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">15. Social Hype vs. On-Chain Reality Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Flags exit-liquidity traps where social buzz spikes vs exchange inflows</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>

            <div className="flex items-center justify-between text-xs bg-[#0B0E14] p-3 rounded-2xl border border-slate-800">
              <div>
                <div className="font-bold text-white">16. Weekly Performance & Mistake Analyzer Agent</div>
                <div className="text-[10px] text-[#94A3B8]">Reviews journal trades to highlight top win-rate pairs & timeframes</div>
              </div>
              <span className="text-emerald-400 font-bold text-[10px] bg-emerald-500/20 px-2 py-0.5 rounded-full">ACTIVE</span>
            </div>
          </div>
        </div>

        {/* Security & Authentication Settings */}
        <div className="bg-[#131722]/90 border border-slate-800 p-4 rounded-3xl space-y-4 backdrop-blur-md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8]">Security & Login</h3>
          
          <div className="flex items-center justify-between">
            <div>
              <div className="font-bold text-sm text-white">Two-Factor Authentication (2FA)</div>
              <div className="text-xs text-[#94A3B8]">Google Authenticator OTP required for logins</div>
            </div>
            <button
              type="button"
              onClick={() => {
                const next = !twoFa;
                setTwoFa(next);
                localStorage.setItem('acsb_two_fa', String(next));
              }}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center ${
                twoFa ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md" />
            </button>
          </div>
        </div>

        {/* Trading Preferences */}
        <div className="bg-[#131722]/90 border border-slate-800 p-4 rounded-3xl space-y-4 backdrop-blur-md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8]">Trading Preferences</h3>

          <div className="flex items-center justify-between">
            <div>
              <div className="font-bold text-sm text-white">Push Notifications</div>
              <div className="text-xs text-[#94A3B8]">Instant TP/SL & AI signal alerts</div>
            </div>
            <button
              type="button"
              onClick={handleTogglePushAlerts}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center ${
                pushNotif && permState === 'granted' ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md" />
            </button>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-800">
            <div>
              <div className="font-bold text-sm text-white">Free Built-in Voice Alerts (Web Speech API)</div>
              <div className="text-xs text-[#94A3B8]">Speak high-confidence signals and TP/SL hits aloud</div>
            </div>
            <button
              type="button"
              onClick={() => {
                const next = !voiceAlertsEnabled;
                setVoiceAlertsEnabled(next);
                localStorage.setItem('acsb_voice_alerts_enabled', next.toString());
                if (next) {
                  speakAlertText('Voice alerts enabled successfully.');
                }
                setSaved(true);
                setTimeout(() => setSaved(false), 2000);
              }}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center ${
                voiceAlertsEnabled ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md" />
            </button>
          </div>

        </div>

        <button
          onClick={handleGeneralSave}
          className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 cursor-pointer"
        >
          Save All Preferences
        </button>
      </div>
    </div>
  );
};
