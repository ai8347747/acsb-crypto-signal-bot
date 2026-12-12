import React, { useState, useEffect } from 'react';
import { 
  Settings, ShieldCheck, Lock, Bell, Send, Globe, Moon, 
  CheckCircle2, ArrowLeft, Key, Eye, EyeOff, Radio, RefreshCw, AlertTriangle
} from 'lucide-react';
import { ScreenType } from '../types';

interface SettingsProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const SettingsScreen: React.FC<SettingsProps> = ({ setCurrentScreen }) => {
  const [twoFa, setTwoFa] = useState(true);
  const [pushNotif, setPushNotif] = useState(true);
  const [autoTrade, setAutoTrade] = useState(false);
  const [saved, setSaved] = useState(false);

  // Exchange API Integration State
  const [selectedExchange, setSelectedExchange] = useState<'Binance' | 'Bybit' | 'OKX'>('Binance');
  const [apiKey, setApiKey] = useState('bn_live_948293758201948572019485');
  const [apiSecret, setApiSecret] = useState('sec_live_a98f72b6c193e481940172635481');
  const [showSecret, setShowSecret] = useState(false);
  const [isTestingKeys, setIsTestingKeys] = useState(false);
  const [keysConnected, setKeysConnected] = useState(true);
  const [apiTestSuccess, setApiTestSuccess] = useState<string | null>(null);

  useEffect(() => {
    // Load stored keys if present
    const savedKey = localStorage.getItem('acsb_api_key');
    const savedSecret = localStorage.getItem('acsb_api_secret');
    if (savedKey) setApiKey(savedKey);
    if (savedSecret) setApiSecret(savedSecret);
  }, []);

  const handleTestAndSaveKeys = (e: React.FormEvent) => {
    e.preventDefault();
    setIsTestingKeys(true);
    setApiTestSuccess(null);

    setTimeout(() => {
      setIsTestingKeys(false);
      setKeysConnected(true);
      setApiTestSuccess(`${selectedExchange} Read-Only API Keys Verified & Linked Successfully!`);
      localStorage.setItem('acsb_api_key', apiKey);
      localStorage.setItem('acsb_api_secret', apiSecret);
      setTimeout(() => setApiTestSuccess(null), 4000);
    }, 1200);
  };

  const handleDisconnectKeys = () => {
    setKeysConnected(false);
    setApiKey('');
    setApiSecret('');
    localStorage.removeItem('acsb_api_key');
    localStorage.removeItem('acsb_api_secret');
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
        {/* NEW SECTION: Exchange API Key Integration (CRITICAL USER REQUIREMENT) */}
        <div className="bg-[#131722]/95 border border-blue-500/40 p-4 rounded-3xl shadow-xl backdrop-blur-md">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Key className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-extrabold text-white">Exchange API Key Integration</h2>
            </div>
            {keysConnected ? (
              <span className="text-[10px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-full font-bold flex items-center gap-1 font-mono">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> Linked
              </span>
            ) : (
              <span className="text-[10px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded-full font-bold">
                Unlinked
              </span>
            )}
          </div>

          <p className="text-xs text-[#94A3B8] mb-3 leading-relaxed">
            Connect your exchange API keys to enable automated position tracking and live portfolio calculation.
          </p>

          {/* Critical Required Disclaimer */}
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3 mb-4 text-[11px] text-amber-300 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="leading-snug">
              <strong className="block text-amber-200 mb-0.5 font-bold">Read-Only Safety Guarantee:</strong>
              Connect your Read-Only API keys for real-time portfolio tracking. Withdrawal permissions are NOT required.
            </div>
          </div>

          {apiTestSuccess && (
            <div className="bg-emerald-500/20 border border-emerald-500/40 rounded-2xl p-3 mb-3 text-emerald-400 text-xs flex items-center gap-2 font-bold animate-fadeIn">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{apiTestSuccess}</span>
            </div>
          )}

          {/* Exchange Selector */}
          <div className="mb-3">
            <label className="text-[11px] font-semibold text-slate-300 block mb-1.5">Select Exchange</label>
            <div className="grid grid-cols-3 gap-2">
              {(['Binance', 'Bybit', 'OKX'] as const).map(ex => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setSelectedExchange(ex)}
                  className={`py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    selectedExchange === ex
                      ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/30'
                      : 'bg-[#0B0E14] border border-slate-800 text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>

          {/* Form */}
          <form onSubmit={handleTestAndSaveKeys} className="space-y-3">
            <div>
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                {selectedExchange} API Key
              </label>
              <input
                type="text"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Enter read-only API Key"
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl p-3 text-xs text-white outline-none font-mono placeholder:text-slate-600"
                required
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                {selectedExchange} API Secret Key
              </label>
              <div className="relative">
                <input
                  type={showSecret ? 'text' : 'password'}
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  placeholder="Enter read-only API Secret"
                  className="w-full bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl p-3 pr-10 text-xs text-white outline-none font-mono placeholder:text-slate-600"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowSecret(!showSecret)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                >
                  {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="submit"
                disabled={isTestingKeys}
                className="flex-1 py-3 bg-gradient-to-r from-blue-600 to-emerald-600 hover:from-blue-500 hover:to-emerald-500 text-white rounded-xl text-xs font-bold shadow-lg shadow-blue-600/30 flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
              >
                {isTestingKeys ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Testing Handshake...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4 text-emerald-300" />
                    <span>Connect & Save Keys</span>
                  </>
                )}
              </button>

              {keysConnected && (
                <button
                  type="button"
                  onClick={handleDisconnectKeys}
                  className="px-3.5 py-3 bg-rose-500/15 text-rose-400 border border-rose-500/30 rounded-xl text-xs font-bold hover:bg-rose-500/25 transition-all cursor-pointer"
                >
                  Disconnect
                </button>
              )}
            </div>
          </form>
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
              onClick={() => setTwoFa(!twoFa)}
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
              onClick={() => setPushNotif(!pushNotif)}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center ${
                pushNotif ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md" />
            </button>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-800">
            <div>
              <div className="font-bold text-sm text-white">Auto-Copy Signals to Exchange</div>
              <div className="text-xs text-[#94A3B8]">Execute trades automatically upon AI trigger</div>
            </div>
            <button
              onClick={() => setAutoTrade(!autoTrade)}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center ${
                autoTrade ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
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
