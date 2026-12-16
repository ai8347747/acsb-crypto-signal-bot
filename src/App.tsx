import React, { useState, useEffect } from 'react';
import { ScreenType, CryptoSignal } from './types';
import { SplashScreen } from './components/SplashScreen';
import { LoginScreen, RegisterScreen, ForgotPasswordScreen, OtpVerificationScreen } from './components/AuthScreens';
import { HomeDashboard } from './components/HomeDashboard';
import { SignalsScreen } from './components/SignalsScreen';
import { SignalDetailsScreen } from './components/SignalDetailsScreen';
import { MarketScannerScreen } from './components/MarketScannerScreen';
import { IndicatorsScreen } from './components/IndicatorsScreen';
import { AiAnalysisScreen } from './components/AiAnalysisScreen';
import { AnalyticsScreen } from './components/AnalyticsScreen';
import { PortfolioScreen } from './components/PortfolioScreen';
import { TradingJournalScreen } from './components/TradingJournalScreen';
import { HistoryScreen } from './components/HistoryScreen';
import { VipSubscriptionScreen } from './components/VipSubscriptionScreen';
import { PaymentScreen } from './components/PaymentScreen';
import { TelegramScreen } from './components/TelegramScreen';
import { NotificationsScreen } from './components/NotificationsScreen';
import { ProfileScreen } from './components/ProfileScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { SupportScreen } from './components/SupportScreen';
import { LeaderboardScreen } from './components/LeaderboardScreen';
import { Navbar } from './components/Navbar';
import { SignalSyncProvider } from './context/SignalSyncContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { OfflineIndicator } from './components/PWAInstallButton';

const AUTH_SCREENS: ScreenType[] = ['splash', 'login', 'register', 'forgot', 'otp'];

function AppContent() {
  const { user, authLoading } = useAuth();
  const [currentScreen, setCurrentScreen] = useState<ScreenType>('splash');
  const [selectedSignal, setSelectedSignal] = useState<CryptoSignal | null>(null);

  useEffect(() => {
    if (!authLoading && user && AUTH_SCREENS.includes(currentScreen)) {
      setCurrentScreen('home');
    }
  }, [authLoading, user, currentScreen]);

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return;
    }
    e.preventDefault();
  };

  return (
    <SignalSyncProvider>
      <div
        onContextMenu={handleContextMenu}
        className="min-h-screen bg-[#0B0E14] text-white font-sans antialiased select-none"
      >
        <OfflineIndicator />
        {/* Mobile container wrapper for stunning mobile UX simulation */}
        <div className="max-w-md mx-auto min-h-screen bg-[#0B0E14] relative shadow-2xl overflow-x-hidden">
          {currentScreen === 'splash' && <SplashScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'login' && <LoginScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'register' && <RegisterScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'forgot' && <ForgotPasswordScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'otp' && <OtpVerificationScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'home' && (
            <HomeDashboard
              setCurrentScreen={setCurrentScreen}
              setSelectedSignal={setSelectedSignal}
            />
          )}
          {currentScreen === 'signals' && (
            <SignalsScreen
              setCurrentScreen={setCurrentScreen}
              setSelectedSignal={setSelectedSignal}
            />
          )}
          {currentScreen === 'signal-detail' && (
            <SignalDetailsScreen
              signal={selectedSignal}
              setCurrentScreen={setCurrentScreen}
            />
          )}
          {currentScreen === 'scanner' && <MarketScannerScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'indicators' && <IndicatorsScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'ai-analysis' && <AiAnalysisScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'analytics' && <AnalyticsScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'portfolio' && <PortfolioScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'journal' && <TradingJournalScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'history' && (
            <HistoryScreen
              setCurrentScreen={setCurrentScreen}
              setSelectedSignal={setSelectedSignal}
            />
          )}
          {currentScreen === 'vip' && <VipSubscriptionScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'payment' && <PaymentScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'telegram' && <TelegramScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'notifications' && <NotificationsScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'profile' && <ProfileScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'settings' && <SettingsScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'support' && <SupportScreen setCurrentScreen={setCurrentScreen} />}
          {currentScreen === 'leaderboard' && <LeaderboardScreen setCurrentScreen={setCurrentScreen} />}

          <Navbar currentScreen={currentScreen} setCurrentScreen={setCurrentScreen} />
        </div>
      </div>
    </SignalSyncProvider>
  );
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMessage: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, errorMessage: error?.message || 'Unexpected rendering error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0B0E14] text-white flex items-center justify-center p-6">
          <div className="max-w-sm w-full bg-[#131722] border border-slate-800 rounded-2xl p-5 text-center space-y-3">
            <h2 className="text-base font-extrabold text-white">Terminal Recovery</h2>
            <p className="text-xs text-slate-400">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs cursor-pointer"
            >
              Reload Terminal
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </AppErrorBoundary>
  );
}
