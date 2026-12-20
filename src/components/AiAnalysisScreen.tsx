import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Send,
  RefreshCw,
  Search,
  Copy,
  Check,
  ShieldAlert,
  TrendingUp,
  Clock,
  Activity,
  ChevronDown,
  Database,
  Wrench,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Layers,
  MessageSquare,
  FileSearch
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync, formatDynamicPrice, SyncedSignalItem } from '../context/SignalSyncContext';
import { TOP_50_SCANNED_COINS } from '../data/scannerData';
import {
  fetchPairRecordsFromFirestore,
  ForensicIndicatorRow,
  ForensicReport,
  ForensicSignalSnapshot,
  ForensicTradeRecord,
  generateDeepForensicReport,
  normalizePairQuery,
  SavedForensicPostMortem,
  saveForensicReportToFirestore
} from '../services/forensicAnalyzer';
import { SlPostMortemDrawer } from './SlPostMortemDrawer';
import { DEFAULT_PORTFOLIO_TIMEZONE, formatLiveTimestamp } from '../utils/tradeOutcome';

interface AiProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

function detectTargetCoin(input: string, livePriceSymbols: string[]): string {
  const upper = input.toUpperCase();
  const explicitMatch = upper.match(/(?:^|\s|\/)([A-Z0-9]{2,10})(?:\/?USDT)?(?:\b|$)/);
  const allBases = new Set<string>(TOP_50_SCANNED_COINS.map(c => c.symbol.toUpperCase()));
  livePriceSymbols.forEach(sym => {
    allBases.add(sym.replace(/USDT$|USD$/i, '').toUpperCase());
  });
  if (explicitMatch && allBases.has(explicitMatch[1])) {
    return `${explicitMatch[1]}USDT`;
  }
  for (const coin of TOP_50_SCANNED_COINS) {
    const symRegex = new RegExp(`\\b${coin.symbol.toUpperCase()}(?:USDT)?\\b`);
    if (symRegex.test(upper) || upper.includes(coin.name.toUpperCase())) {
      return `${coin.symbol.toUpperCase()}USDT`;
    }
  }
  return 'BTCUSDT';
}

function outcomeBadgeClasses(label: ForensicTradeRecord['outcomeLabel']): string {
  if (label === '10%+ TP HIT') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
  }
  if (label === 'SL HIT') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
  }
  if (label === 'BREAKEVEN / SMALL') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40';
}

function signalChipClasses(sig: ForensicIndicatorRow['signal']): string {
  if (sig === 'LONG') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
  if (sig === 'SHORT') return 'bg-rose-500/15 text-rose-300 border-rose-500/35';
  if (sig === 'VETO') return 'bg-amber-500/20 text-amber-300 border-amber-500/45';
  if (sig === 'DATA_UNAVAILABLE') return 'bg-slate-800 text-slate-400 border-slate-700';
  return 'bg-slate-700/40 text-slate-300 border-slate-600/50';
}

function verdictClasses(verdict: ForensicIndicatorRow['verdict']): string {
  if (verdict === 'ACCURATE') return 'text-emerald-300';
  if (verdict === 'MISLED') return 'text-rose-300';
  return 'text-slate-400';
}

export const AiAnalysisScreen: React.FC<AiProps> = ({ setCurrentScreen }) => {
  const {
    syncedSignals,
    closedSignals,
    prices,
    getLivePrice,
    pollError,
    isConnected,
    isWebSocketActive
  } = useSignalSync();

  const [mode, setMode] = useState<'forensic' | 'chat'>('forensic');

  // Forensic Analyzer State
  const [pairInput, setPairInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchedPairDisplay, setSearchedPairDisplay] = useState<string>('');
  const [foundTrades, setFoundTrades] = useState<ForensicTradeRecord[]>([]);
  const [foundSnapshots, setFoundSnapshots] = useState<ForensicSignalSnapshot[]>([]);
  const [dynWeights, setDynWeights] = useState<Record<string, number>>({});
  const [savedPostMortems, setSavedPostMortems] = useState<SavedForensicPostMortem[]>([]);
  const [selectedTradeId, setSelectedTradeId] = useState<string>('');
  const [report, setReport] = useState<ForensicReport | null>(null);
  const [savedToCloud, setSavedToCloud] = useState<boolean>(false);
  const [savingReport, setSavingReport] = useState<boolean>(false);
  const [indicatorView, setIndicatorView] = useState<'super_ten' | 'all'>('super_ten');
  const [copiedToast, setCopiedToast] = useState<boolean>(false);
  const [drawerSignal, setDrawerSignal] = useState<SyncedSignalItem | null>(null);
  const [showSavedHistory, setShowSavedHistory] = useState<boolean>(false);
  const [fetchedFromCloud, setFetchedFromCloud] = useState<boolean>(false);

  // Quick Chat Fallback State (keeps existing commands intact)
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: 'Hello! I am **AmtolaWhale AI** (ACSB).\n\nSwitch to **Forensic** mode above to search any pair (e.g., `TRX/USDT`, `BTC/USDT`) for a full Bengali + technical post-mortem, or run commands like `/btc`, `/eth`, `/signals`, `/portfolio`, `/whales`, `/smc`, or `/help`.'
    }
  ]);

  const allContextSignals = useMemo(() => {
    const map = new Map<string, SyncedSignalItem>();
    for (const s of [...syncedSignals, ...closedSignals]) {
      if (s?.id && !map.has(s.id)) map.set(s.id, s);
    }
    return Array.from(map.values()).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  }, [syncedSignals, closedSignals]);

  const livePriceMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [sym, tick] of Object.entries(prices)) {
      if (tick && tick.price > 0) map[sym.toUpperCase()] = tick.price;
    }
    return map;
  }, [prices]);

  const quickPairChips = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of allContextSignals) {
      const p = s.pair || normalizePairQuery(s.symbol).pair;
      if (p && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
      if (out.length >= 6) break;
    }
    for (const fallback of ['TRX/USDT', 'BTC/USDT', 'ETH/USDT', 'SOL/USDT']) {
      if (out.length >= 6) break;
      if (!seen.has(fallback)) {
        seen.add(fallback);
        out.push(fallback);
      }
    }
    return out;
  }, [allContextSignals]);

  const normalizedPreview = useMemo(() => {
    const trimmed = pairInput.trim();
    if (!trimmed) return null;
    return normalizePairQuery(trimmed);
  }, [pairInput]);

  const runAnalysisForTrade = async (
    trade: ForensicTradeRecord,
    snapshots: ForensicSignalSnapshot[],
    weights: Record<string, number>
  ) => {
    setAnalyzing(true);
    setSavedToCloud(false);
    setSearchError(null);
    try {
      const generated = await generateDeepForensicReport(trade, snapshots, weights);
      setReport(generated);
      setSavingReport(true);
      const ok = await saveForensicReportToFirestore(generated);
      setSavedToCloud(ok);
      setSavedPostMortems((prev) => {
        const nextItem: SavedForensicPostMortem = {
          docId: generated.id,
          tradeDocId: generated.trade.docId,
          symbol: generated.trade.symbol,
          pair: generated.trade.pair,
          direction: generated.trade.direction,
          outcomeLabel: generated.trade.outcomeLabel,
          roiPct: generated.trade.roiPct,
          rootCauseTag: generated.rootCause.tag,
          createdAtIso: generated.generatedAtIso,
          dateKey: generated.trade.dateKey,
          fullReportText: generated.markdownReport
        };
        const filtered = prev.filter((p) => p.docId !== nextItem.docId);
        return [nextItem, ...filtered];
      });
    } catch {
      setSearchError('ফরেঞ্জিক বিশ্লেষণ তৈরি করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
    } finally {
      setAnalyzing(false);
      setSavingReport(false);
    }
  };

  const handleSearchPair = async (e?: React.FormEvent, explicitPair?: string) => {
    if (e) e.preventDefault();
    const raw = (explicitPair ?? pairInput).trim();
    if (!raw) {
      setSearchError('অনুগ্রহ করে একটি পেয়ার লিখুন (যেমন: TRX/USDT, BTC/USDT)।');
      return;
    }

    const norm = normalizePairQuery(raw);
    if (!norm.symbol) {
      setSearchError('সঠিক ক্রিপ্টো পেয়ার লিখুন (যেমন: trx/usd, trxusdt বা BTC/USDT)।');
      return;
    }

    if (explicitPair) setPairInput(norm.pair);
    setSearching(true);
    setSearchError(null);
    setSearchedPairDisplay(norm.pair);
    setReport(null);
    setFoundTrades([]);
    setSelectedTradeId('');

    try {
      const lookup = await fetchPairRecordsFromFirestore(raw, allContextSignals, livePriceMap);
      setFetchedFromCloud(lookup.fetchedFromFirestore);
      setFoundTrades(lookup.trades);
      setFoundSnapshots(lookup.snapshots);
      setDynWeights(lookup.dynWeights);
      setSavedPostMortems(lookup.savedPostMortems);

      if (lookup.trades.length === 0) {
        setSearchError(
          `${norm.pair}-এর জন্য Firestore বা পোর্টফোলিও হিস্ট্রিতে এখনো কোনো ট্রেড রেকর্ড পাওয়া যায়নি।`
        );
        return;
      }

      const newest = lookup.trades[0];
      setSelectedTradeId(newest.id);
      await runAnalysisForTrade(newest, lookup.snapshots, lookup.dynWeights);
    } catch {
      setSearchError('Firestore থেকে ডেটা লোড করতে সমস্যা হয়েছে। ইন্টারনেট সংযোগ যাচাই করুন।');
    } finally {
      setSearching(false);
    }
  };

  const handleSelectTrade = async (tradeId: string) => {
    setSelectedTradeId(tradeId);
    const chosen = foundTrades.find((t) => t.id === tradeId);
    if (chosen) {
      await runAnalysisForTrade(chosen, foundSnapshots, dynWeights);
    }
  };

  const handleCopyFullAnalysis = async (customText?: string) => {
    const text = customText ?? report?.markdownReport;
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedToast(true);
      setTimeout(() => setCopiedToast(false), 2600);
    } catch {
      // Fallback textarea copy already attempted above
    }
  };

  // Auto-load most recent trade on first visit if user has active/closed trades
  useEffect(() => {
    if (!pairInput && foundTrades.length === 0 && !report && allContextSignals.length > 0) {
      const preferred =
        allContextSignals.find((s) => s.stoppedOut || s.highestTpHit > 0) || allContextSignals[0];
      if (preferred?.pair) {
        setPairInput(preferred.pair);
      }
    }
  }, [allContextSignals.length]);

  const displayedIndicators = useMemo(() => {
    if (!report) return [];
    return indicatorView === 'super_ten'
      ? report.indicators.filter((r) => r.isSuperTen)
      : report.indicators;
  }, [report, indicatorView]);

  const handleSendCommand = async (e?: React.FormEvent, customText?: string) => {
    if (e) e.preventDefault();
    const textToSend = (customText ?? query).trim();
    if (!textToSend || loading) return;

    const userMessage = textToSend;
    const lower = userMessage.toLowerCase();
    setChatHistory(prev => [...prev, { role: 'user', text: userMessage }]);
    if (!customText) setQuery('');
    setLoading(true);

    try {
      if (lower === '/help' || lower === 'help') {
        const helpText = [
          '🤖 **AmtolaWhale AI — Available Commands:**',
          '',
          '• `/btc`, `/eth`, `/sol`, `/avax`, or any Top-50 coin — Live institutional analysis',
          '• `/signals` — Active 85%+ institutional signals & TP/SL levels',
          '• `/portfolio` — Live ROI & active/closed position breakdown',
          '• `/whales` or `/feargreed` — Live market breadth & 24H high-volume movers',
          '• `/smc` — Smart Money Concepts (Order Blocks, FVG & liquidity sweep)'
        ].join('\n');
        setChatHistory(prev => [...prev, { role: 'assistant', text: helpText }]);
        return;
      }

      if (lower === '/portfolio' || lower === 'portfolio') {
        if (syncedSignals.length === 0 && closedSignals.length === 0) {
          setChatHistory(prev => [
            ...prev,
            { role: 'assistant', text: '📊 No active or closed synced signals yet.' }
          ]);
          return;
        }
        const activeRows = syncedSignals.map(sig => {
          const live = getLivePrice(sig.symbol);
          const refPrice = live > 0 ? live : sig.entryPrice;
          const rawPct = sig.entryPrice > 0
            ? (sig.direction === 'LONG'
                ? (refPrice - sig.entryPrice) / sig.entryPrice
                : (sig.entryPrice - refPrice) / sig.entryPrice) * sig.leverageNum * 100
            : 0;
          return { sig, live, rawPct };
        });
        const avgRoi = activeRows.length
          ? activeRows.reduce((acc, r) => acc + r.rawPct, 0) / activeRows.length
          : 0;
        const preview = activeRows
          .slice(0, 5)
          .map(
            r =>
              `• **${r.sig.pair}** (${r.sig.direction} ${r.sig.leverageNum}x) — ${
                r.live > 0 ? `$${formatDynamicPrice(r.live)}` : 'Price syncing'
              } (${r.rawPct >= 0 ? '+' : ''}${r.rawPct.toFixed(1)}% ROI)`
          )
          .join('\n');
        setChatHistory(prev => [
          ...prev,
          {
            role: 'assistant',
            text: `📊 **Live Synced Portfolio (${syncedSignals.length} Active, ${closedSignals.length} Closed):**\nAvg Active ROI: ${avgRoi >= 0 ? '+' : ''}${avgRoi.toFixed(2)}%\n\n${preview || 'No active positions.'}`
          }
        ]);
        return;
      }

      if (lower === '/signals' || lower === 'signals') {
        if (syncedSignals.length > 0) {
          const listStr = syncedSignals
            .slice(0, 5)
            .map(s => `• **${s.pair}** (${s.direction} • ${s.score}%) Entry: ${s.entryRange} | SL: $${s.stopLossFormatted}`)
            .join('\n');
          setChatHistory(prev => [...prev, { role: 'assistant', text: `🚀 **LIVE SIGNALS (${syncedSignals.length}):**\n\n${listStr}` }]);
          return;
        }
      }

      if (lower === '/whales' || lower === '/feargreed') {
        const liveTicks = Object.values(prices).filter(t => t && t.price > 0);
        if (liveTicks.length === 0) {
          const msg = pollError && !isConnected && !isWebSocketActive
            ? 'API Connection Error'
            : 'Market feed is still connecting. Please try again in a few seconds.';
          setChatHistory(prev => [...prev, { role: 'assistant', text: msg }]);
          return;
        }
        const greenCount = liveTicks.filter(t => t.change24h >= 0).length;
        const breadth = Math.round((greenCount / liveTicks.length) * 100);
        const topMovers = [...liveTicks]
          .sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h))
          .slice(0, 4)
          .map(t => `• **${t.symbol}**: $${formatDynamicPrice(t.price)} (${t.change24h >= 0 ? '+' : ''}${t.change24h.toFixed(2)}%)`)
          .join('\n');
        setChatHistory(prev => [...prev, { role: 'assistant', text: `📊 **Market Breadth:** ${breadth}/100\n\n${topMovers}` }]);
        return;
      }

      const targetCoin = detectTargetCoin(userMessage, Object.keys(prices));
      const res = await fetch('/api/ai-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: userMessage, coin: targetCoin, timeframe: '4H' })
      });
      if (!res.ok) throw new Error('API Connection Error');
      const data = await res.json();
      setChatHistory(prev => [...prev, { role: 'assistant', text: data.analysis || 'API Connection Error' }]);
    } catch {
      setChatHistory(prev => [...prev, { role: 'assistant', text: 'API Connection Error' }]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-28 px-4 pt-5 max-w-md mx-auto">
      {/* Instant Copy Toast */}
      {copiedToast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] bg-emerald-600 text-white px-4 py-2 rounded-xl shadow-2xl shadow-emerald-950/60 border border-emerald-400/50 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          <span>Copied! ✅</span>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="min-w-0">
          <h1 className="text-lg font-extrabold flex items-center gap-2 tracking-tight">
            <Bot className="w-5 h-5 text-cyan-400 shrink-0" />
            <span className="truncate">AIBot Forensic</span>
          </h1>
          <p className="text-[11px] text-[#94A3B8] truncate">
            Trade Post-Mortem &amp; Root-Cause Analyzer
          </p>
        </div>

        {/* Mode Switch */}
        <div className="flex items-center bg-[#111827] border border-slate-800 rounded-xl p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setMode('forensic')}
            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
              mode === 'forensic'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <FileSearch className="w-3.5 h-3.5" />
            <span>Forensic</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('chat')}
            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
              mode === 'chat'
                ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Chat</span>
          </button>
        </div>
      </div>

      {mode === 'forensic' ? (
        <div className="space-y-4">
          {/* 1. Pair Search & Smart Matching */}
          <form onSubmit={handleSearchPair} className="space-y-2">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={pairInput}
                  onChange={(e) => setPairInput(e.target.value)}
                  placeholder="Enter pair, e.g., TRX/USDT, BTC/USDT"
                  className="w-full min-h-[44px] bg-[#111827] border border-slate-700/80 focus:border-cyan-500 rounded-xl pl-9 pr-3 py-2.5 text-xs text-white placeholder:text-slate-500 outline-none font-medium"
                />
              </div>
              <button
                type="submit"
                disabled={searching || analyzing}
                className="min-h-[44px] px-4 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 disabled:opacity-50 text-xs font-bold text-white flex items-center gap-1.5 shadow-lg shadow-cyan-900/30 cursor-pointer shrink-0"
              >
                {searching || analyzing ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                <span>Analyze</span>
              </button>
            </div>

            {normalizedPreview && normalizedPreview.symbol && (
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 px-1">
                <span>
                  Smart Match: <strong className="text-cyan-300">{normalizedPreview.pair}</strong> ({normalizedPreview.symbol})
                </span>
                <span className="flex items-center gap-1 text-slate-400">
                  <Database className="w-3 h-3 text-cyan-400" />
                  {fetchedFromCloud ? 'Firestore Live' : 'Firestore + Local'}
                </span>
              </div>
            )}

            {/* Quick Pair Chips from real trades */}
            <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
              {quickPairChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={searching || analyzing}
                  onClick={() => handleSearchPair(undefined, chip)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                    searchedPairDisplay === chip
                      ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                      : 'bg-[#111827] border-slate-800 hover:border-slate-600 text-slate-300'
                  }`}
                >
                  {chip}
                </button>
              ))}
            </div>
          </form>

          {/* Compact Trade Selector when multiple trades exist */}
          {foundTrades.length > 1 && (
            <div className="bg-[#111827] border border-slate-800 rounded-2xl p-3">
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Select Past Trade ({foundTrades.length} found for {searchedPairDisplay})
                </label>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </div>
              <select
                value={selectedTradeId}
                onChange={(e) => handleSelectTrade(e.target.value)}
                disabled={analyzing}
                className="w-full min-h-[40px] bg-[#0B1120] border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white outline-none focus:border-cyan-500"
              >
                {foundTrades.map((t, idx) => {
                  const sign = t.roiPct >= 0 ? '+' : '';
                  const dt = formatLiveTimestamp(t.createdAtMs, DEFAULT_PORTFOLIO_TIMEZONE);
                  return (
                    <option key={t.id} value={t.id}>
                      #{idx + 1} · {t.direction} {t.leverageNum}x · {t.outcomeLabel} ({sign}{t.roiPct.toFixed(1)}%) · {dt}
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {/* Error / Empty State */}
          {searchError && (
            <div className="bg-amber-500/10 border border-amber-500/35 rounded-2xl p-4 flex items-start gap-2.5 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="leading-relaxed">{searchError}</div>
            </div>
          )}

          {/* Loading State */}
          {(searching || analyzing) && (
            <div className="bg-[#111827] border border-cyan-500/30 rounded-2xl p-6 text-center space-y-2">
              <RefreshCw className="w-7 h-7 text-cyan-400 animate-spin mx-auto" />
              <div className="text-sm font-bold text-white">
                {searching ? 'Firestore রেকর্ড খোঁজা হচ্ছে...' : 'Deep Forensic Post-Mortem তৈরি হচ্ছে...'}
              </div>
              <p className="text-[11px] text-[#94A3B8]">
                Reading signals_history, trades_portfolio, SUPER TEN snapshots &amp; live Binance audit
              </p>
            </div>
          )}

          {/* Initial Empty Prompt */}
          {!searching && !analyzing && !report && !searchError && (
            <div className="bg-[#111827] border border-slate-800 rounded-2xl p-6 text-center space-y-2.5">
              <FileSearch className="w-9 h-9 text-cyan-400/80 mx-auto" />
              <h2 className="text-sm font-extrabold text-white">
                যেকোনো পেয়ারের গভীর ফরেনসিক পোস্ট-মর্টেম
              </h2>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                উপরে পেয়ার লিখুন (যেমন <span className="font-mono text-cyan-300">trx/usd</span>,{' '}
                <span className="font-mono text-cyan-300">trxusdt</span> বা{' '}
                <span className="font-mono text-cyan-300">BTC/USDT</span>)। ACSB সরাসরি Firestore থেকে
                ট্রেডটি বের করে কেন SL বা 10%+ TP হিট করলো তা বাংলায় ও টেকনিক্যাল মেট্রিকসহ বিশ্লেষণ করবে।
              </p>
            </div>
          )}

          {/* Full Forensic Report View */}
          {!searching && !analyzing && report && (
            <div className="space-y-3.5">
              {/* 3. Prominent One-Click Copy Full Analysis Button */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyFullAnalysis()}
                  className={`flex-1 min-h-[44px] px-4 py-2.5 rounded-xl border text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer transition-all shadow-lg ${
                    copiedToast
                      ? 'bg-emerald-600 border-emerald-400 text-white shadow-emerald-900/40'
                      : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 border-emerald-400/40 text-white shadow-emerald-950/40'
                  }`}
                >
                  {copiedToast ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedToast ? 'Copied! ✅' : 'Copy Full Analysis'}</span>
                </button>

                {report.trade.rawSignal && (
                  <button
                    type="button"
                    onClick={() => setDrawerSignal(report.trade.rawSignal || null)}
                    className="min-h-[44px] px-3 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-700 text-[11px] font-bold text-cyan-300 flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Layers className="w-4 h-4" />
                    <span>Chart</span>
                  </button>
                )}
              </div>

              {/* Firestore Persistence Indicator */}
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 px-1">
                <span className="flex items-center gap-1.5">
                  <Database className="w-3 h-3 text-emerald-400" />
                  {savingReport
                    ? 'Saving to postmortem_logs...'
                    : savedToCloud
                    ? 'Saved permanently in Firestore (postmortem_logs)'
                    : 'Saved locally & queued for Firestore'}
                </span>
                <span>{report.summary.timeframe}</span>
              </div>

              {/* Analysis Card Wrapper */}
              <div className="bg-[#0F1821] border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
                {/* Section 1: Trade Summary */}
                <div className="p-4 border-b border-slate-800/80 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {report.summary.outcomeLabel === 'SL HIT' ? (
                          <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                        ) : report.summary.outcomeLabel === '10%+ TP HIT' ? (
                          <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <Activity className="w-4 h-4 text-cyan-400 shrink-0" />
                        )}
                        <h2 className="text-base font-black text-white tracking-tight">
                          {report.summary.pair}
                        </h2>
                        <span
                          className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md border ${
                            report.summary.direction === 'LONG'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                              : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                          }`}
                        >
                          {report.summary.direction} {report.summary.leverageNum}x
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] font-mono text-[#94A3B8] mt-1">
                        <Clock className="w-3 h-3" />
                        <span>{report.summary.entryTimeDhaka} (Asia/Dhaka)</span>
                      </div>
                    </div>

                    <span
                      className={`text-[10px] font-mono font-extrabold px-2 py-1 rounded-lg border whitespace-nowrap ${outcomeBadgeClasses(
                        report.summary.outcomeLabel
                      )}`}
                    >
                      {report.summary.outcomeLabel}
                    </span>
                  </div>

                  {/* Metrics Grid */}
                  <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-[11px]">
                    <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2.5">
                      <div className="text-[9px] uppercase text-slate-400">Entry Price</div>
                      <div className="font-black text-cyan-300 mt-0.5">{report.summary.entryPriceFormatted}</div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2.5">
                      <div className="text-[9px] uppercase text-slate-400">{report.summary.exitLabel}</div>
                      <div className="font-black text-white mt-0.5">{report.summary.exitOrCurrentPriceFormatted}</div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2.5">
                      <div className="text-[9px] uppercase text-slate-400">Stop Loss (SL)</div>
                      <div className="font-black text-rose-400 mt-0.5">{report.summary.slFormatted}</div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2.5">
                      <div className="text-[9px] uppercase text-slate-400">Exact ROI %</div>
                      <div
                        className={`font-black mt-0.5 ${
                          report.summary.roiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {report.summary.roiPct >= 0 ? '+' : ''}
                        {report.summary.roiPct.toFixed(2)}%
                      </div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2.5">
                      <div className="text-[9px] uppercase text-slate-400">TP1 / TP2</div>
                      <div className="font-bold text-emerald-300 mt-0.5 text-[10px] truncate">
                        {report.summary.tp1Formatted} / {report.summary.tp2Formatted}
                      </div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2.5">
                      <div className="text-[9px] uppercase text-slate-400">MTF 1H / 4H</div>
                      <div className="font-bold text-slate-200 mt-0.5 text-[10px] truncate">
                        {report.summary.mtf1hBias} / {report.summary.mtf4hBias}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Section 2: Root Cause Analysis */}
                <div
                  className={`p-4 border-b border-slate-800/80 space-y-2 ${
                    report.summary.outcomeLabel === 'SL HIT'
                      ? 'bg-rose-950/15'
                      : report.summary.outcomeLabel === '10%+ TP HIT'
                      ? 'bg-emerald-950/15'
                      : 'bg-slate-900/20'
                  }`}
                >
                  <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                    2. Root Cause Analysis (কেন {report.summary.outcomeLabel}?)
                  </div>
                  <div className="text-sm font-extrabold text-white leading-snug">
                    {report.rootCause.headlineBn}
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    {report.rootCause.explanationBn}
                  </p>
                  <div className="bg-[#0B1120]/80 border border-slate-800 rounded-xl p-2.5 text-[11px] text-slate-300 leading-relaxed">
                    <span className="font-bold text-cyan-300">Entry vs Reality: </span>
                    {report.rootCause.entryVsRealityBn}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {report.rootCause.detectedDrivers.map((drv, i) => (
                      <span
                        key={i}
                        className="text-[10px] font-mono bg-[#0B1120] border border-slate-700 text-slate-300 px-2 py-0.5 rounded-md"
                      >
                        {drv}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Section 3: Indicator-by-Indicator Snapshot (At Entry) */}
                <div className="p-4 border-b border-slate-800/80 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                      3. Entry Indicator Snapshot
                    </div>
                    <div className="flex bg-[#0B1120] border border-slate-800 rounded-lg p-0.5 text-[10px] font-bold">
                      <button
                        type="button"
                        onClick={() => setIndicatorView('super_ten')}
                        className={`px-2 py-1 rounded-md cursor-pointer ${
                          indicatorView === 'super_ten'
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        SUPER TEN (10)
                      </button>
                      <button
                        type="button"
                        onClick={() => setIndicatorView('all')}
                        className={`px-2 py-1 rounded-md cursor-pointer ${
                          indicatorView === 'all'
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        All ({report.indicators.length})
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {displayedIndicators.map((row) => (
                      <div
                        key={row.indicatorId}
                        className={`rounded-xl border p-2.5 space-y-1.5 ${
                          row.verdict === 'MISLED'
                            ? 'bg-rose-950/15 border-rose-500/30'
                            : row.verdict === 'ACCURATE'
                            ? 'bg-emerald-950/10 border-emerald-500/25'
                            : 'bg-[#0B1120] border-slate-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[11px] font-bold text-white leading-tight">
                                {row.name}
                              </span>
                              {row.isSuperTen && (
                                <span className="text-[8px] font-mono font-bold px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                  S10
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 mt-0.5 break-words">
                              {row.metricValue}
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border ${signalChipClasses(
                                row.signal
                              )}`}
                            >
                              {row.signal === 'DATA_UNAVAILABLE' ? 'N/A' : row.signal}
                            </span>
                            <span className={`text-[10px] font-bold ${verdictClasses(row.verdict)}`}>
                              {row.verdictLabel}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 pt-1 border-t border-slate-800/70">
                          <span>Conf: {row.confidencePct}% · DynWt: {row.dynWeight}</span>
                          <span>{row.category}</span>
                        </div>
                        <p className="text-[11px] text-slate-300 leading-snug">{row.reasonBn}</p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Section 4: Master Confluence & False-Signal Audit */}
                <div className="p-4 border-b border-slate-800/80 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                      4. Master Confluence Audit
                    </span>
                    <span className="text-xs font-mono font-black text-white bg-[#0B1120] px-2.5 py-1 rounded-lg border border-slate-700">
                      {report.confluenceAudit.scoreDisplay}
                    </span>
                  </div>

                  <p className="text-xs text-slate-200 leading-relaxed">
                    {report.confluenceAudit.auditSummaryBn}
                  </p>

                  <div className="grid grid-cols-3 gap-2 text-center font-mono text-[10px]">
                    <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl py-2">
                      <div className="text-emerald-300 font-black text-sm">
                        {report.confluenceAudit.agreeRightCount}
                      </div>
                      <div className="text-emerald-200/80">Accurate ✅</div>
                    </div>
                    <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl py-2">
                      <div className="text-rose-300 font-black text-sm">
                        {report.confluenceAudit.misledCount}
                      </div>
                      <div className="text-rose-200/80">Misled ⚠️</div>
                    </div>
                    <div className="bg-slate-800/60 border border-slate-700 rounded-xl py-2">
                      <div className="text-slate-200 font-black text-sm">
                        {report.confluenceAudit.neutralCount}
                      </div>
                      <div className="text-slate-400">Neutral ⚪</div>
                    </div>
                  </div>

                  {report.confluenceAudit.falseConfirmNames.length > 0 && (
                    <div className="text-[11px] text-rose-200 bg-rose-950/20 border border-rose-500/25 rounded-xl p-2.5">
                      <span className="font-bold">ভুল/বিলম্বিত কনফার্মেশন: </span>
                      {report.confluenceAudit.falseConfirmNames.join(', ')}
                    </div>
                  )}

                  {report.confluenceAudit.votedRightNames.length > 0 && (
                    <div className="text-[11px] text-emerald-200 bg-emerald-950/20 border border-emerald-500/25 rounded-xl p-2.5">
                      <span className="font-bold">সঠিক সিগন্যাল/সতর্কতা: </span>
                      {report.confluenceAudit.votedRightNames.join(', ')}
                    </div>
                  )}
                </div>

                {/* Section 5: Actionable Tuning Suggestions */}
                <div className="p-4 space-y-2.5 bg-[#0C141D]">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5" />
                    <span>5. Actionable Tuning Suggestions</span>
                  </div>

                  <div className="space-y-2">
                    {report.tuningSuggestions.map((item, idx) => (
                      <div
                        key={idx}
                        className="bg-[#0B1120] border border-amber-500/25 rounded-xl p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-white">{item.titleBn}</span>
                          <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 shrink-0">
                            {item.priority}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-cyan-300">{item.target}</div>
                        <p className="text-[11px] text-slate-300 leading-relaxed">{item.detailBn}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Saved Past Post-Mortems from Firestore */}
              {savedPostMortems.length > 0 && (
                <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowSavedHistory((v) => !v)}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-bold text-slate-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Database className="w-3.5 h-3.5 text-cyan-400" />
                      Saved Firestore Post-Mortems ({savedPostMortems.length})
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform ${
                        showSavedHistory ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {showSavedHistory && (
                    <div className="px-4 pb-3 space-y-2 border-t border-slate-800/80 pt-2">
                      {savedPostMortems.slice(0, 6).map((pm) => (
                        <div
                          key={pm.docId}
                          className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-bold text-white truncate">
                              {pm.pair} · {pm.direction} · {pm.outcomeLabel}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400">
                              {pm.dateKey} · ROI {pm.roiPct >= 0 ? '+' : ''}
                              {pm.roiPct.toFixed(1)}%
                            </div>
                          </div>
                          {pm.fullReportText && (
                            <button
                              type="button"
                              onClick={() => handleCopyFullAnalysis(pm.fullReportText)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-cyan-300 flex items-center gap-1 cursor-pointer shrink-0"
                            >
                              <Copy className="w-3 h-3" />
                              <span>Copy</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Quick Chat Mode (preserves existing slash commands) */
        <div className="space-y-4">
          <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-none">
            {['/btc', '/eth', '/signals', '/whales', '/portfolio', '/feargreed', '/smc', '/help'].map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={loading}
                onClick={() => handleSendCommand(undefined, cmd)}
                className="bg-[#111827] border border-purple-500/30 hover:border-purple-500 disabled:opacity-50 px-3 py-1.5 rounded-xl text-xs font-bold text-purple-300 whitespace-nowrap cursor-pointer"
              >
                {cmd}
              </button>
            ))}
          </div>

          <div className="space-y-4 mb-24">
            {chatHistory.map((msg, idx) => (
              <div
                key={idx}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] p-4 rounded-3xl text-xs leading-relaxed whitespace-pre-wrap ${
                    msg.role === 'user'
                      ? 'bg-blue-600 text-white rounded-br-none shadow-lg shadow-blue-600/20'
                      : 'bg-[#111827] border border-slate-800 text-slate-200 rounded-bl-none shadow-xl'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            ))}
            {loading && (
              <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl text-xs text-[#94A3B8] flex items-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-purple-400" />
                <span>AmtolaWhale AI analyzing order blocks &amp; whale data...</span>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => handleSendCommand(e)}
            className="fixed bottom-20 left-0 right-0 max-w-md mx-auto px-4 bg-[#0B1120]/95 backdrop-blur-md py-3 flex gap-2 z-40 border-t border-slate-800"
          >
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ask AmtolaWhale AI or type /btc, /signals..."
              className="flex-1 bg-[#111827] border border-slate-800 rounded-2xl px-4 py-3 text-xs text-white outline-none focus:border-purple-500"
            />
            <button
              type="submit"
              disabled={loading}
              className="bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 disabled:opacity-50 px-4 py-3 rounded-2xl text-white font-bold flex items-center justify-center shadow-lg shadow-purple-600/30 cursor-pointer"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {/* Optional Interactive Chart Replay Drawer */}
      {drawerSignal && (
        <SlPostMortemDrawer signal={drawerSignal} onClose={() => setDrawerSignal(null)} />
      )}
    </div>
  );
};
