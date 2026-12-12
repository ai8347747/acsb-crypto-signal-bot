import React from 'react';
import { Bell, Zap, TrendingUp, ShieldAlert } from 'lucide-react';
import { ScreenType } from '../types';

interface NotifProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const NotificationsScreen: React.FC<NotifProps> = ({ setCurrentScreen }) => {
  const notifications = [
    { title: 'TP1 Hit on ETHUSDT', desc: 'Target 1 achieved at $3,750 (+4.8% profit).', time: '10 mins ago', type: 'success' },
    { title: 'New VIP Signal: BTCUSDT', desc: 'AI Bot generated high confidence buy setup.', time: '25 mins ago', type: 'signal' },
    { title: 'Market Volatility Alert', desc: 'Bitcoin testing major $95k resistance level with heavy volume.', time: '1 hour ago', type: 'alert' },
    { title: 'Welcome to ACSB VIP Pro', desc: 'Your golden subscription is now fully activated.', time: '1 day ago', type: 'vip' }
  ];

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <Bell className="w-6 h-6 text-emerald-400" /> Notifications
          </h1>
          <p className="text-xs text-[#94A3B8]">Real-time trade alerts & system announcements</p>
        </div>
      </div>

      <div className="space-y-3">
        {notifications.map((n, i) => (
          <div key={i} className="bg-[#111827] border border-slate-800 p-4 rounded-3xl flex items-start gap-3">
            <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
              n.type === 'success' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' :
              n.type === 'signal' ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30' :
              'bg-amber-500/20 text-amber-400 border border-amber-500/30'
            }`}>
              <Zap className="w-5 h-5" />
            </div>
            <div className="flex-1">
              <div className="flex justify-between items-center mb-1">
                <span className="font-extrabold text-sm">{n.title}</span>
                <span className="text-[10px] text-[#94A3B8]">{n.time}</span>
              </div>
              <p className="text-xs text-[#94A3B8] leading-relaxed">{n.desc}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
