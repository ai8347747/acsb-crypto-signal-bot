import React from 'react';
import { Crown, ArrowRight, ArrowLeft } from 'lucide-react';
import { ScreenType } from '../types';

interface VipProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const VipSubscriptionScreen: React.FC<VipProps> = ({ setCurrentScreen }) => {
  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-10 h-10 rounded-2xl bg-[#111827] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
            title="Back to Home"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <Crown className="w-6 h-6 text-amber-400" /> VIP Subscription Plans
            </h1>
            <p className="text-xs text-[#94A3B8]">Unlock ultra-low latency signals & private Telegram</p>
          </div>
        </div>
      </div>

      {/* Golden VIP Card Design */}
      <div className="bg-gradient-to-tr from-amber-600 via-yellow-500 to-amber-400 p-6 rounded-3xl text-slate-950 mb-6 shadow-2xl relative overflow-hidden">
        <div className="absolute -right-10 -bottom-10 w-40 h-40 bg-white/20 rounded-full blur-2xl pointer-events-none" />
        <div className="flex items-center justify-between mb-4">
          <span className="bg-slate-950 text-amber-400 font-black text-xs px-3 py-1 rounded-full uppercase tracking-wider">
            GOLDEN VIP PRO
          </span>
          <Crown className="w-8 h-8 text-slate-950" />
        </div>
        <div className="text-3xl font-black mb-1">$49 <span className="text-sm font-bold opacity-75">/ month</span></div>
        <p className="text-xs font-medium text-slate-900 mb-6">Full access to AI Signal Bot, VIP Channel & 0.5s instant alerts.</p>
        <button
          onClick={() => setCurrentScreen('payment')}
          className="w-full py-4 bg-slate-950 hover:bg-slate-900 text-amber-400 font-extrabold rounded-2xl shadow-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          <span>Upgrade to VIP Pro</span>
          <ArrowRight className="w-5 h-5" />
        </button>
      </div>

      {/* Plans Comparison */}
      <div className="space-y-3">
        <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl">
          <div className="flex justify-between items-center mb-3">
            <h3 className="font-bold text-sm">Free Starter Plan</h3>
            <span className="text-xs text-[#94A3B8]">Current</span>
          </div>
          <ul className="space-y-2 text-xs text-[#94A3B8] mb-4">
            <li className="flex items-center gap-2">✓ 3 Delayed Signals Daily</li>
            <li className="flex items-center gap-2">✓ Basic Market Scanner</li>
            <li className="flex items-center gap-2">✕ VIP Telegram Access</li>
          </ul>
        </div>
      </div>
    </div>
  );
};
