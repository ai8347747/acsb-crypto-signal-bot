import React from 'react';
import { Award, Crown, TrendingUp } from 'lucide-react';
import { ScreenType } from '../types';
import { LEADERBOARD_USERS } from '../data/mockData';

interface LeaderboardProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const LeaderboardScreen: React.FC<LeaderboardProps> = ({ setCurrentScreen }) => {
  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <Award className="w-6 h-6 text-yellow-400" /> Trader Leaderboard
          </h1>
          <p className="text-xs text-[#94A3B8]">Top performing traders using ACSB AI signals</p>
        </div>
      </div>

      {/* Top 3 Podium Cards */}
      <div className="grid grid-cols-3 gap-2 mb-6">
        {[LEADERBOARD_USERS[1], LEADERBOARD_USERS[0], LEADERBOARD_USERS[2]].map((u, i) => {
          const isFirst = u.rank === 1;
          return (
            <div 
              key={u.rank} 
              className={`bg-[#111827] border rounded-3xl p-4 text-center relative ${
                isFirst ? 'border-amber-400 bg-gradient-to-b from-amber-500/10 to-[#111827] -mt-3' : 'border-slate-800'
              }`}
            >
              <div className="text-2xl mb-1">{u.avatar}</div>
              <div className="font-extrabold text-xs truncate">{u.username}</div>
              <div className="text-xs font-black text-emerald-400 mt-1">+{u.roi}%</div>
              <div className="text-[10px] text-[#94A3B8] mt-0.5">{u.profit}</div>
              <div className={`mt-2 text-[10px] font-bold px-2 py-0.5 rounded-full inline-block ${
                isFirst ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-300'
              }`}>
                #{u.rank}
              </div>
            </div>
          );
        })}
      </div>

      {/* Leaderboard List */}
      <div className="space-y-3">
        {LEADERBOARD_USERS.map((user) => (
          <div key={user.rank} className="bg-[#111827] border border-slate-800 p-4 rounded-3xl flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-slate-800 flex items-center justify-center font-bold text-xs text-amber-400">
                {user.rank}
              </div>
              <div className="w-10 h-10 rounded-xl bg-blue-600/10 border border-blue-500/20 flex items-center justify-center text-lg">
                {user.avatar}
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="font-extrabold text-sm">{user.username}</span>
                  {user.isVip && <Crown className="w-3.5 h-3.5 text-amber-400" />}
                </div>
                <div className="text-[10px] text-[#94A3B8]">Verified Trader</div>
              </div>
            </div>
            <div className="text-right">
              <div className="font-bold text-sm text-emerald-400">+{user.roi}% ROI</div>
              <div className="text-[10px] text-[#94A3B8]">{user.profit}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
