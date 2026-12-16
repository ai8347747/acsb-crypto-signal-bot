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

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
