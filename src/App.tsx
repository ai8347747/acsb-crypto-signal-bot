import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react';
import { ScreenType, CryptoSignal } from './types';
import { HomeDashboard } from './components/HomeDashboard';
import { Navbar } from './components/Navbar';
import { SignalSyncProvider, useSignalSync, SyncedSignalItem } from './context/SignalSyncContext';
import { AppDataProvider, useAppData } from './context/AppDataContext';
import { TradingSettingsProvider } from './context/TradingSettingsContext';
import { AuthProvider } from './context/AuthContext';
import { OfflineIndicator } from './components/PWAInstallButton';
import { AlertCircle, X, RefreshCw } from 'lucide-react';

function retryDynamicImport<T>(loader: () => Promise<T>, retries = 2, delayMs = 350): Promise<T> {
  return loader().catch((err) => {
    if (retries <= 0) throw err;
    return new Promise<T>((resolve, reject) => {
      window.setTimeout(() => {
        retryDynamicImport(loader, retries - 1, delayMs * 2).then(resolve, reject);
      }, delayMs);
    });
  });
}

function lazyWithRetry<T extends React.ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  return lazy(() => retryDynamicImport(loader));
}

const loadSignalsScreen = () => import('./components/SignalsScreen').then(m => ({ default: m.SignalsScreen }));
const loadAutoTradingScreen = () => import('./components/AutoTradingScreen').then(m => ({ default: m.AutoTradingScreen }));
const loadPortfolioScreen = () => import('./components/PortfolioScreen').then(m => ({ default: m.PortfolioScreen }));
const loadAnalyticsScreen = () => import('./components/AnalyticsScreen').then(m => ({ default: m.AnalyticsScreen }));

const SignalsScreen = lazyWithRetry(loadSignalsScreen);
const SignalDetailsScreen = lazyWithRetry(() => import('./components/SignalDetailsScreen').then(m => ({ default: m.SignalDetailsScreen })));
const MarketScannerScreen = lazyWithRetry(() => import('./components/MarketScannerScreen').then(m => ({ default: m.MarketScannerScreen })));
const IndicatorsScreen = lazyWithRetry(() => import('./components/IndicatorsScreen').then(m => ({ default: m.IndicatorsScreen })));
const DeltaRiverTerminal = lazyWithRetry(() => import('./components/DeltaRiverTerminal').then(m => ({ default: m.DeltaRiverTerminal })));
const TradeForensicsDashboard = lazyWithRetry(() => import('./components/TradeForensicsDashboard').then(m => ({ default: m.TradeForensicsDashboard })));
const BookmapCoinglassTerminal = lazyWithRetry(() => import('./components/BookmapCoinglassTerminal').then(m => ({ default: m.BookmapCoinglassTerminal })));
const AiAnalysisScreen = lazyWithRetry(() => import('./components/AiAnalysisScreen').then(m => ({ default: m.AiAnalysisScreen })));
const AIBotScreen = lazyWithRetry(() => import('./components/AIBotScreen').then(m => ({ default: m.AIBotScreen })));
const AutoTradingScreen = lazyWithRetry(loadAutoTradingScreen);
const AnalyticsScreen = lazyWithRetry(loadAnalyticsScreen);
const PortfolioScreen = lazyWithRetry(loadPortfolioScreen);
const TradingJournalScreen = lazyWithRetry(() => import('./components/TradingJournalScreen').then(m => ({ default: m.TradingJournalScreen })));
const HistoryScreen = lazyWithRetry(() => import('./components/HistoryScreen').then(m => ({ default: m.HistoryScreen })));
const VipSubscriptionScreen = lazyWithRetry(() => import('./components/VipSubscriptionScreen').then(m => ({ default: m.VipSubscriptionScreen })));
const PaymentScreen = lazyWithRetry(() => import('./components/PaymentScreen').then(m => ({ default: m.PaymentScreen })));
const TelegramScreen = lazyWithRetry(() => import('./components/TelegramScreen').then(m => ({ default: m.TelegramScreen })));
const NotificationsScreen = lazyWithRetry(() => import('./components/NotificationsScreen').then(m => ({ default: m.NotificationsScreen })));
const ProfileScreen = lazyWithRetry(() => import('./components/ProfileScreen').then(m => ({ default: m.ProfileScreen })));
const SettingsScreen = lazyWithRetry(() => import('./components/SettingsScreen').then(m => ({ default: m.SettingsScreen })));
const SupportScreen = lazyWithRetry(() => import('./components/SupportScreen').then(m => ({ default: m.SupportScreen })));
const LeaderboardScreen = lazyWithRetry(() => import('./components/LeaderboardScreen').then(m => ({ default: m.LeaderboardScreen })));

const ScreenSkeleton: React.FC = () => (
  <div className="min-h-screen bg-[#0B0E14] px-4 pt-6 pb-28 max-w-md mx-auto animate-pulse space-y-4">
    <div className="flex items-center justify-between">
      <div className="h-7 w-36 bg-slate-800/80 rounded-xl" />
      <div className="h-8 w-16 bg-slate-800/80 rounded-xl" />
    </div>
    <div className="h-28 w-full bg-[#131722] border border-slate-800/60 rounded-2xl" />
    <div className="h-44 w-full bg-[#131722] border border-slate-800/60 rounded-2xl" />
    <div className="h-32 w-full bg-[#131722] border border-slate-800/60 rounded-2xl" />
  </div>
);

const VALID_TAB_SCREENS: Record<string, ScreenType> = {
  home: 'home',
  signals: 'signals',
  portfolio: 'portfolio',
  aibot: 'aibot',
  autotrade: 'autotrade',
  autotrading: 'autotrade',
  'auto-trading': 'autotrade',
  trade: 'autotrade',
  analytics: 'analytics',
  profile: 'profile',
  indicators: 'indicators',
  scanner: 'scanner',
  history: 'history',
  telegram: 'telegram',
  settings: 'settings',
  notifications: 'notifications',
  deltariver: 'deltariver',
  forensics: 'forensics',
  bookmap: 'pro-terminal',
  coinglass: 'pro-terminal',
  proterminal: 'pro-terminal',
  'pro-terminal': 'pro-terminal'
};

function matchesSignalDeepLink(sig: SyncedSignalItem, rawQuery: string): boolean {
  const target = rawQuery.trim().replace(/^#/, '').toLowerCase();
  if (!target) return false;
  if (sig.id.toLowerCase() === target) return true;
  if (sig.signalCode && sig.signalCode.replace(/^#/, '').toLowerCase() === target) return true;
  // Support compact display code match like SIG-102 or suffix
  const digits = sig.id.replace(/\D/g, '');
  if (digits.length >= 3 && `sig-${digits.slice(-4)}` === target) return true;
  return false;
}

function cleanUrlSearchParams(): void {
  try {
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState({}, '', window.location.pathname + window.location.hash);
    }
  } catch {
    // Ignore history replaceState restriction
  }
}

function AppContent() {
  const {
    syncedSignals,
    closedSignals,
    isSyncingGitHub,
    isReconnecting: signalsReconnecting,
    firestoreReady,
    lastGitHubSyncAt,
    setPortfolioFilter
  } = useSignalSync();
  const { isReconnecting: appDataReconnecting } = useAppData();

  const [currentScreen, setCurrentScreen] = useState<ScreenType>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tabParam = (params.get('tab') || '').toLowerCase();
      const signalIdParam = params.get('signalId');
      if (signalIdParam) return VALID_TAB_SCREENS[tabParam] || 'signals';
      if (tabParam && VALID_TAB_SCREENS[tabParam]) return VALID_TAB_SCREENS[tabParam];
    } catch {
      // Fallback to live home dashboard
    }
    return 'home';
  });

  const [bootSettled, setBootSettled] = useState(false);
  useEffect(() => {
    const settleTimer = window.setTimeout(() => setBootSettled(true), 4000);
    // Warm up primary bottom-nav chunks during idle time so switching tabs feels instant
    const prefetchTimer = window.setTimeout(() => {
      void loadSignalsScreen().catch(() => {});
      void loadAutoTradingScreen().catch(() => {});
      void loadPortfolioScreen().catch(() => {});
      void loadAnalyticsScreen().catch(() => {});
    }, 1500);
    return () => {
      window.clearTimeout(settleTimer);
      window.clearTimeout(prefetchTimer);
    };
  }, []);

  const showReconnectingPill = bootSettled && Boolean(signalsReconnecting || appDataReconnecting);

  const [selectedSignal, setSelectedSignal] = useState<CryptoSignal | null>(null);
  const [deltaRiverInit, setDeltaRiverInit] = useState<{ symbol?: string; side?: 'LONG' | 'SHORT' }>({});
  const [pendingDeepLink, setPendingDeepLink] = useState<{ tab: string | null; signalId: string | null } | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      const signalId = params.get('signalId');
      if (signalId || tab) return { tab, signalId };
    } catch {
      // Ignore
    }
    return null;
  });
  const [focusedSignalId, setFocusedSignalId] = useState<string | null>(null);
  const [deepLinkToast, setDeepLinkToast] = useState<string | null>(null);
  const [deepLinkWaitTimedOut, setDeepLinkWaitTimedOut] = useState(false);

  const showToast = useCallback((message: string) => {
    setDeepLinkToast(message);
    window.setTimeout(() => {
      setDeepLinkToast(prev => (prev === message ? null : prev));
    }, 5000);
  }, []);

  // Re-read deep link params whenever the browser URL changes (back/forward or external navigation)
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      const signalId = params.get('signalId');
      if (signalId || tab) {
        setDeepLinkWaitTimedOut(false);
        setPendingDeepLink({ tab, signalId });
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Give initial sync up to 6 seconds before reporting a deep-linked signalId as missing
  useEffect(() => {
    if (!pendingDeepLink?.signalId) return;
    const timer = window.setTimeout(() => setDeepLinkWaitTimedOut(true), 6000);
    return () => window.clearTimeout(timer);
  }, [pendingDeepLink?.signalId]);

  // Resolve deep-linked tab and signalId cleanly once signals are hydrated
  useEffect(() => {
    if (!pendingDeepLink) return;
    const { tab, signalId } = pendingDeepLink;
    const normalizedTab = (tab || '').toLowerCase();

    if (!signalId) {
      if (normalizedTab && VALID_TAB_SCREENS[normalizedTab]) {
        setCurrentScreen(VALID_TAB_SCREENS[normalizedTab]);
      }
      cleanUrlSearchParams();
      setPendingDeepLink(null);
      return;
    }

    const activeMatch = syncedSignals.find(s => matchesSignalDeepLink(s, signalId));
    if (activeMatch) {
      setFocusedSignalId(activeMatch.id);
      setCurrentScreen('signals');
      cleanUrlSearchParams();
      setPendingDeepLink(null);
      return;
    }

    const closedMatch = closedSignals.find(s => matchesSignalDeepLink(s, signalId));
    if (closedMatch) {
      setPortfolioFilter('all');
      setFocusedSignalId(closedMatch.id);
      setCurrentScreen('portfolio');
      cleanUrlSearchParams();
      setPendingDeepLink(null);
      return;
    }

    // Wait until BOTH initial backend sync AND Firestore onSnapshot finish (or timeout) before reporting missing
    const hydrationComplete = !isSyncingGitHub && lastGitHubSyncAt !== null && firestoreReady;
    if (hydrationComplete || deepLinkWaitTimedOut) {
      if (normalizedTab && VALID_TAB_SCREENS[normalizedTab]) {
        setCurrentScreen(VALID_TAB_SCREENS[normalizedTab]);
      } else {
        setCurrentScreen('signals');
      }
      showToast(`Signal ${signalId.startsWith('#') ? signalId : `#${signalId}`} was not found or has expired.`);
      cleanUrlSearchParams();
      setPendingDeepLink(null);
    }
  }, [pendingDeepLink, syncedSignals, closedSignals, isSyncingGitHub, firestoreReady, lastGitHubSyncAt, deepLinkWaitTimedOut, setPortfolioFilter, showToast]);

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

  const clearFocusedSignal = useCallback(() => {
    setFocusedSignalId(null);
  }, []);

  return (
    <div
      onContextMenu={handleContextMenu}
      className="min-h-screen bg-[#0B0E14] text-white font-sans antialiased select-none"
    >
      <OfflineIndicator />
      {showReconnectingPill && (
        <div
          role="status"
          className="fixed top-2 right-3 z-[90] px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[10px] font-bold flex items-center gap-1.5 backdrop-blur-md shadow-lg pointer-events-none"
        >
          <RefreshCw className="w-3 h-3 text-amber-300 animate-spin" />
          <span>Reconnecting...</span>
        </div>
      )}
      {/* Deep-Link Toast Notification */}
      {deepLinkToast && (
        <div
          role="status"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] max-w-sm w-[calc(100%-2rem)] bg-[#131722]/95 border border-amber-500/45 text-amber-200 px-3.5 py-2.5 rounded-2xl shadow-2xl flex items-center justify-between gap-2 text-xs backdrop-blur-md"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="truncate font-semibold">{deepLinkToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeepLinkToast(null)}
            className="text-slate-400 hover:text-white cursor-pointer shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Responsive container: wide workbench for DeltaRiver, Trade Forensics & Pro Terminal, mobile-first simulator for standard tabs */}
      <div className={`${currentScreen === 'forensics' || currentScreen === 'pro-terminal' || currentScreen === 'deltariver' ? 'max-w-[1440px]' : 'max-w-md'} mx-auto min-h-screen bg-[#0B0E14] relative shadow-2xl overflow-x-hidden`}>
        {currentScreen === 'home' && (
          <HomeDashboard
            setCurrentScreen={setCurrentScreen}
            setSelectedSignal={setSelectedSignal}
          />
        )}
        <Suspense fallback={<ScreenSkeleton />}>
        {currentScreen === 'signals' && (
          <SignalsScreen
            setCurrentScreen={setCurrentScreen}
            setSelectedSignal={setSelectedSignal}
            focusedSignalId={focusedSignalId}
            onConsumeFocusedSignal={clearFocusedSignal}
          />
        )}
        {currentScreen === 'signal-detail' && (
          <SignalDetailsScreen
            signal={selectedSignal}
            setCurrentScreen={setCurrentScreen}
          />
        )}
        {currentScreen === 'scanner' && <MarketScannerScreen setCurrentScreen={setCurrentScreen} />}
        {currentScreen === 'indicators' && (
          <IndicatorsScreen
            setCurrentScreen={setCurrentScreen}
            onOpenDeltaRiver={(symbol, side) => {
              setDeltaRiverInit({ symbol, side });
              setCurrentScreen('deltariver');
            }}
          />
        )}
        {currentScreen === 'deltariver' && (
          <DeltaRiverTerminal
            setCurrentScreen={setCurrentScreen}
            initialSymbol={deltaRiverInit.symbol}
            initialSide={deltaRiverInit.side}
          />
        )}
        {currentScreen === 'forensics' && (
          <TradeForensicsDashboard
            setCurrentScreen={setCurrentScreen}
            initialTradeId={focusedSignalId}
          />
        )}
        {currentScreen === 'pro-terminal' && (
          <BookmapCoinglassTerminal
            setCurrentScreen={setCurrentScreen}
            initialSymbol={deltaRiverInit.symbol}
            onOpenDeltaRiver={(symbol) => {
              setDeltaRiverInit({ symbol });
              setCurrentScreen('deltariver');
            }}
          />
        )}
        {currentScreen === 'ai-analysis' && <AiAnalysisScreen setCurrentScreen={setCurrentScreen} />}
        {currentScreen === 'aibot' && <AIBotScreen setCurrentScreen={setCurrentScreen} />}
        {currentScreen === 'autotrade' && <AutoTradingScreen setCurrentScreen={setCurrentScreen} />}
        {currentScreen === 'analytics' && <AnalyticsScreen setCurrentScreen={setCurrentScreen} />}
        {currentScreen === 'portfolio' && (
          <PortfolioScreen
            setCurrentScreen={setCurrentScreen}
            focusedSignalId={focusedSignalId}
            onConsumeFocusedSignal={clearFocusedSignal}
          />
        )}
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
        </Suspense>

        <Navbar currentScreen={currentScreen} setCurrentScreen={setCurrentScreen} />
      </div>
    </div>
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
        <TradingSettingsProvider>
          <SignalSyncProvider>
            <AppDataProvider>
              <AppContent />
            </AppDataProvider>
          </SignalSyncProvider>
        </TradingSettingsProvider>
      </AuthProvider>
    </AppErrorBoundary>
  );
}
