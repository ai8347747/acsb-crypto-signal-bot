import React from 'react';
import { Home, Zap, PieChart, Bot, BarChart3, User } from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync } from '../context/SignalSyncContext';

interface NavbarProps {
  currentScreen: ScreenType;
  setCurrentScreen: (screen: ScreenType) => void;
}

export const Navbar: React.FC<NavbarProps> = ({ currentScreen, setCurrentScreen }) => {
  const { setPortfolioFilter } = useSignalSync();
  const navItems = [
    { id: 'home' as ScreenType, label: 'Home', icon: Home },
    { id: 'signals' as ScreenType, label: 'Signals', icon: Zap },
    { id: 'portfolio' as ScreenType, label: 'Portfolio', icon: PieChart },
    { id: 'aibot' as ScreenType, label: 'AIBot', icon: Bot },
    { id: 'analytics' as ScreenType, label: 'Analytics', icon: BarChart3 },
    { id: 'profile' as ScreenType, label: 'Profile', icon: User },
  ];

  // Don't show navbar on auth/splash screens
  const hiddenScreens: ScreenType[] = ['splash', 'login', 'register', 'forgot', 'otp'];
  if (hiddenScreens.includes(currentScreen)) {
    return null;
  }

  // Map nested sub-screens to their parent bottom-nav tab
  const activeNavId: ScreenType =
    currentScreen === 'signal-detail'
      ? 'signals'
      : currentScreen === 'history'
      ? 'analytics'
      : ['settings', 'telegram', 'vip', 'payment', 'support', 'leaderboard', 'notifications'].includes(currentScreen)
      ? 'profile'
      : currentScreen;

  return (
    <div className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-[#131722]/95 backdrop-blur-xl border-t border-slate-800/80 px-2 py-2.5 z-50 flex items-center justify-between">
      {navItems.map((item) => {
        const Icon = item.icon;
        const isActive = activeNavId === item.id;
        return (
          <button
            key={item.id}
            onClick={() => {
              if (item.id === 'portfolio') {
                setPortfolioFilter('all');
              }
              setCurrentScreen(item.id);
            }}
            className={`flex flex-col items-center gap-1 transition-all cursor-pointer ${
              isActive ? 'text-blue-400 scale-105' : 'text-[#94A3B8] hover:text-white'
            }`}
          >
            <div className={`p-1.5 rounded-xl ${isActive ? 'bg-blue-600/20 border border-blue-500/30' : ''}`}>
              <Icon className="w-5 h-5" />
            </div>
            <span className="text-[10px] font-medium">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
};
