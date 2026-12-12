import React from 'react';
import { User, Crown, Award, Settings, ShieldCheck, LogOut, ChevronRight, Send, Headphones, Key } from 'lucide-react';
import { ScreenType } from '../types';

interface ProfileProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const ProfileScreen: React.FC<ProfileProps> = ({ setCurrentScreen }) => {
  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <User className="w-6 h-6 text-blue-400" /> Trader Profile
          </h1>
          <p className="text-xs text-[#94A3B8]">Account credentials & VIP status</p>
        </div>
        <button
          onClick={() => setCurrentScreen('settings')}
          className="p-2.5 bg-[#111827] border border-slate-800 rounded-xl text-[#94A3B8] hover:text-white"
        >
          <Settings className="w-5 h-5" />
        </button>
      </div>

      {/* User Card */}
      <div className="bg-gradient-to-r from-[#111827] to-slate-900 border border-blue-500/30 p-5 rounded-3xl mb-6 shadow-xl flex items-center gap-4">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-blue-600 to-emerald-400 p-[2px]">
          <div className="w-full h-full bg-[#111827] rounded-[14px] flex items-center justify-center font-black text-xl text-emerald-400">
            AT
          </div>
        </div>
        <div>
          <div className="flex items-center gap-2">
            <span className="font-extrabold text-base">AmtolaWhalePro</span>
            <span className="bg-amber-400 text-slate-950 font-black text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1">
              <Crown className="w-3 h-3" /> VIP PRO
            </span>
          </div>
          <div className="text-xs text-[#94A3B8] mt-0.5">trader@amtola.io • ID: #849204</div>
          <div className="text-[10px] text-emerald-400 font-semibold mt-1 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" /> Identity Verified (Level 2)
          </div>
        </div>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-3 gap-2 mb-6">
        <div className="bg-[#111827] p-3 rounded-2xl border border-slate-800 text-center">
          <div className="text-[10px] text-[#94A3B8]">Win Rate</div>
          <div className="text-sm font-bold text-emerald-400 mt-1">86.4%</div>
        </div>
        <div className="bg-[#111827] p-3 rounded-2xl border border-slate-800 text-center">
          <div className="text-[10px] text-[#94A3B8]">Total Profit</div>
          <div className="text-sm font-bold text-blue-400 mt-1">+$48,250</div>
        </div>
        <div className="bg-[#111827] p-3 rounded-2xl border border-slate-800 text-center">
          <div className="text-[10px] text-[#94A3B8]">Signals Used</div>
          <div className="text-sm font-bold text-amber-400 mt-1">342</div>
        </div>
      </div>

      {/* Menu options */}
      <div className="space-y-2 mb-6">
        {[
          { label: 'Exchange API Keys (Binance / Bybit)', icon: Key, screen: 'settings' as ScreenType, badge: 'Active' },
          { label: 'VIP Subscription & Upgrade', icon: Crown, screen: 'vip' as ScreenType },
          { label: 'Telegram Bot & Channel', icon: Send, screen: 'telegram' as ScreenType },
          { label: 'Global Leaderboard', icon: Award, screen: 'leaderboard' as ScreenType },
          { label: 'Support Center & FAQs', icon: Headphones, screen: 'support' as ScreenType },
          { label: 'Settings & Security', icon: Settings, screen: 'settings' as ScreenType },
        ].map((item, i) => {
          const Icon = item.icon;
          return (
            <button
              key={i}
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

      <button
        onClick={() => setCurrentScreen('login')}
        className="w-full py-4 bg-rose-500/10 border border-rose-500/30 text-rose-400 font-bold rounded-2xl flex items-center justify-center gap-2 cursor-pointer hover:bg-rose-500/20 transition-all"
      >
        <LogOut className="w-4 h-4" />
        <span>Log Out Account</span>
      </button>
    </div>
  );
};
