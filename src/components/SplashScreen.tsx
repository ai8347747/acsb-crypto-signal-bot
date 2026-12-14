import React from 'react';
import { Bot, Sparkles, ArrowRight, ShieldCheck } from 'lucide-react';
import { ScreenType } from '../types';
import { useAuth } from '../context/AuthContext';
import { PWAInstallButton } from './PWAInstallButton';

interface Props {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const SplashScreen: React.FC<Props> = ({ setCurrentScreen }) => {
  const { user, enterGuestMode } = useAuth();

  const handleGetStarted = () => {
    if (user) {
      setCurrentScreen('home');
    } else {
      setCurrentScreen('login');
    }
  };

  const handleOpenLiveDashboard = () => {
    enterGuestMode();
    setCurrentScreen('home');
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col items-center justify-between p-6 relative overflow-hidden">
      {/* Background Glow Elements */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-blue-600/20 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-10 right-10 w-80 h-80 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />

      {/* Top Badge */}
      <div className="pt-8 z-10">
        <div className="flex items-center gap-2 bg-[#111827]/80 border border-blue-500/30 px-4 py-2 rounded-full backdrop-blur-md">
          <Sparkles className="w-4 h-4 text-emerald-400 animate-pulse" />
          <span className="text-xs font-medium tracking-wider text-blue-200">AI-POWERED TRADING BOT</span>
        </div>
      </div>

      {/* Center Logo & Branding */}
      <div className="flex flex-col items-center text-center z-10 max-w-sm my-auto">
        <div className="relative mb-6">
          <div className="w-28 h-28 rounded-3xl bg-gradient-to-tr from-blue-600 via-blue-500 to-emerald-400 p-[2px] shadow-2xl shadow-blue-500/30 animate-bounce-slow">
            <div className="w-full h-full bg-[#111827] rounded-[22px] flex items-center justify-center">
              <Bot className="w-14 h-14 text-emerald-400" />
            </div>
          </div>
          <div className="absolute -bottom-2 -right-2 bg-gradient-to-r from-amber-500 to-yellow-400 text-slate-950 font-black text-[10px] px-2.5 py-1 rounded-full uppercase tracking-wider shadow-lg">
            VIP PRO
          </div>
        </div>

        <h1 className="text-3xl font-extrabold tracking-tight bg-gradient-to-r from-white via-blue-100 to-blue-300 bg-clip-text text-transparent mb-2">
          AMTOLA CRYPTO <br />SIGNAL BOT
        </h1>
        <div className="text-amber-400 font-bold tracking-widest text-xs uppercase mb-3 bg-amber-400/10 py-1 px-3 rounded-md border border-amber-400/20">
          ACSB • Scan. Analyze. Profit.
        </div>
        <p className="text-[#94A3B8] text-sm leading-relaxed max-w-xs">
          Real-time Binance WebSocket price tracking, institutional confluence scanning, and Telegram signal alerts.
        </p>
      </div>

      {/* Bottom Actions & Trust */}
      <div className="w-full max-w-sm z-10 pb-6 flex flex-col gap-3">
        <div className="flex items-center justify-center gap-2 text-xs text-[#94A3B8] mb-1">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <span>Zero-Key Public Binance API • SSL Secured</span>
        </div>

        <button
          type="button"
          onClick={handleGetStarted}
          className="w-full py-4 px-6 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-3 transition-all transform active:scale-98 cursor-pointer"
        >
          <span>{user ? 'Open Dashboard' : 'Get Started'}</span>
          <ArrowRight className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={handleOpenLiveDashboard}
          className="w-full py-3 px-6 bg-[#111827] border border-slate-800 hover:bg-slate-800 text-[#94A3B8] hover:text-white font-medium rounded-2xl text-sm transition-all cursor-pointer"
        >
          Open Live Dashboard
        </button>

        <PWAInstallButton variant="button" />
      </div>
    </div>
  );
};
