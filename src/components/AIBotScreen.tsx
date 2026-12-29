import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  Bot,
  Search,
  Send,
  Copy,
  Check,
  AlertTriangle,
  Database,
  LayoutGrid,
  Table2,
  Calendar,
  Sparkles,
  Trophy,
  RefreshCw,
  ArrowLeft,
  Filter,
  X,
  Activity,
  Target,
  ShieldAlert,
  Gauge,
  BarChart3,
  Cpu
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync } from '../context/SignalSyncContext';
import {
  AIBotDateFilter,
  AIBotAuditReport,
  parseMultilingualQuery,
  runReadOnlySupabaseSlAudit,
  formatFullAuditReportText,
  SUPER_TEN_META
} from '../services/aibotForensics';

interface AIBotScreenProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

const DATE_FILTER_OPTIONS: Array<{ value: AIBotDateFilter; label: string }> = [
  { value: 'ALL', label: 'All Time' },
  { value: 'TODAY', label: 'Today' },
  { value: 'YESTERDAY', label: 'Yesterday' },
  { value: 'LAST_7_DAYS', label: 'Last 7 Days' }
];

const QUICK_CHIPS: Array<{ label: string; query: string; dateFilter: AIBotDateFilter }> = [
  { label: 'আজকের রিপোর্ট', query: 'আজকের রিপোর্ট', dateFilter: 'TODAY' },
  { label: 'সক্রিয় ট্রেড', query: 'সক্রিয় ট্রেড', dateFilter: 'ALL' },
  { label: '+5.5% এর কাছে', query: '+5.5% এর কাছে', dateFilter: 'ALL' },
  { label: 'ইন্ডিকেটর বিশ্লেষণ', query: 'ইন্ডিকেটর বিশ্লেষণ', dateFilter: 'ALL' },
  { label: 'টপ কয়েন', query: 'টপ কয়েন', dateFilter: 'ALL' },
  { label: 'বট হেলথ', query: 'বট হেলথ', dateFilter: 'ALL' }
];

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to hidden textarea copy for iframe contexts
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function fmtSigned(v: number): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '—';
  if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return v.toFixed(4).replace(/\.?0+$/, '');
  return v.toFixed(6).replace(/\.?0+$/, '');
}

function fmtDhakaTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' });
}

export const AIBotScreen: React.FC<AIBotScreenProps> = ({ setCurrentScreen }) => {
  const { allPortfolioSignals } = useSignalSync();
  const [queryInput, setQueryInput] = useState<string>('');
  const [dateFilter, setDateFilter] = useState<AIBotDateFilter>('TODAY');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reports, setReports] = useState<AIBotAuditReport[]>([]);
  const [dbKnownSymbols, setDbKnownSymbols] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [activeIndFilter, setActiveIndFilter] = useState<string | null>(null);
  const latestReqIdRef = useRef<number>(0);

  const knownSymbols = useMemo(() => {
    const set = new Set<string>(dbKnownSymbols);
    allPortfolioSignals.forEach((s) => {
      if (s?.symbol) set.add(s.symbol.toUpperCase());
    });
    return Array.from(set);
  }, [dbKnownSymbols, allPortfolioSignals]);

  const livePreview = useMemo(() => {
    if (!queryInput.trim()) return null;
    return parseMultilingualQuery(queryInput, dateFilter, knownSymbols);
  }, [queryInput, dateFilter, knownSymbols]);

  const executeAudit = useCallback(
    async (rawQuery: string, overrideDate?: AIBotDateFilter) => {
      const reqId = ++latestReqIdRef.current;
      const effectiveDate = overrideDate ?? dateFilter;
      const parsed = parseMultilingualQuery(rawQuery, effectiveDate, knownSymbols);
      if (overrideDate) {
        setDateFilter(overrideDate);
      } else if (parsed.dateFilter !== dateFilter && rawQuery.trim()) {
        setDateFilter(parsed.dateFilter);
      }

      setLoading(true);
      setErrorMsg(null);
      setActiveIndFilter(parsed.indicatorFilter);

      try {
        const result = await runReadOnlySupabaseSlAudit(parsed);
        if (reqId !== latestReqIdRef.current) return;
        if (Array.isArray(result.knownSymbols) && result.knownSymbols.length > 0) {
          setDbKnownSymbols((prev) => Array.from(new Set([...prev, ...result.knownSymbols])));
        }
        setReports((prev) => [result, ...prev].slice(0, 8));
      } catch (err: any) {
        if (reqId !== latestReqIdRef.current) return;
        setErrorMsg(err?.message || 'Supabase থেকে ডাটা পড়তে সমস্যা হয়েছে।');
      } finally {
        if (reqId === latestReqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [dateFilter, knownSymbols]
  );

  // Auto-load today's live analyst summary on mount
  useEffect(() => {
    void executeAudit('আজকের রিপোর্ট', 'TODAY');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = queryInput.trim();
    if (!trimmed) {
      void executeAudit('আজকের রিপোর্ট', dateFilter);
      return;
    }
    void executeAudit(trimmed);
  };

  const handleCopyReport = async (report: AIBotAuditReport) => {
    const formatted = formatFullAuditReportText(report);
    const ok = await copyTextSafe(formatted);
    if (ok) {
      setCopiedId(report.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === report.id ? null : prev));
      }, 2400);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-5 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-9 h-9 rounded-xl bg-[#131722] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-purple-600/30 to-cyan-500/20 border border-purple-500/40 flex items-center justify-center shrink-0">
            <Bot className="w-5 h-5 text-purple-300" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-extrabold tracking-tight text-white leading-tight truncate">
              AIBot Live Analyst
            </h1>
            <p className="text-[10px] text-slate-400 flex items-center gap-1 truncate">
              <Database className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>বাংলা / English / Banglish • Supabase Live</span>
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setViewMode((m) => (m === 'cards' ? 'table' : 'cards'))}
          className="px-2.5 py-1.5 rounded-xl bg-[#131722] border border-slate-800 text-[10px] font-bold text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
          title="Toggle Cards / Table view"
        >
          {viewMode === 'cards' ? (
            <>
              <Table2 className="w-3.5 h-3.5 text-cyan-400" />
              <span>Table</span>
            </>
          ) : (
            <>
              <LayoutGrid className="w-3.5 h-3.5 text-cyan-400" />
              <span>Cards</span>
            </>
          )}
        </button>
      </div>

      {/* Date Filter & Full SL Audit Action */}
      <div className="bg-[#131722] border border-slate-800/90 rounded-2xl p-3 mb-3 space-y-2.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={dateFilter}
              onChange={(e) => {
                const next = e.target.value as AIBotDateFilter;
                setDateFilter(next);
              }}
              aria-label="Date filter"
              className="w-full bg-[#0B0E14] border border-slate-700/80 rounded-xl pl-8 pr-2.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-cyan-500/70"
            >
              {DATE_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void executeAudit('all sl report', dateFilter)}
            className="px-3 py-2 rounded-xl bg-gradient-to-r from-rose-600 to-amber-500 hover:from-rose-500 hover:to-amber-400 disabled:opacity-60 text-white text-[11px] font-extrabold shadow-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0"
          >
            {loading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>SL Audit Report</span>
          </button>
        </div>

        {/* Exact 6 One-Tap Quick-Reply Chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={loading}
              onClick={() => {
                setQueryInput(chip.query);
                void executeAudit(chip.query, chip.dateFilter);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#0B0E14] hover:bg-slate-800/90 border border-slate-700/80 text-[10px] font-bold text-cyan-300 whitespace-nowrap cursor-pointer shrink-0 transition-colors"
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {/* Multilingual Smart Input Bar */}
      <form onSubmit={handleSubmit} className="mb-3">
        <div className="relative flex items-center bg-[#131722] border border-slate-700/80 focus-within:border-purple-500/70 rounded-2xl px-3 py-2 gap-2">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder='জিজ্ঞাসা করুন: "BTC er indicator kemon?", "bot thikmoto cholche?", "win rate"'
            className="flex-1 bg-transparent text-xs text-white placeholder-slate-500 focus:outline-none min-w-0"
          />
          {queryInput && (
            <button
              type="button"
              onClick={() => setQueryInput('')}
              className="text-slate-500 hover:text-slate-300 cursor-pointer shrink-0"
              aria-label="Clear query"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="submit"
            disabled={loading}
            className="w-8 h-8 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 flex items-center justify-center text-white cursor-pointer shrink-0"
            aria-label="Run query"
          >
            {loading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Live Intent Preview */}
        {livePreview && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[10px] text-slate-400">
            <span className="text-slate-500">Detected:</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
              {livePreview.language === 'BN' ? 'বাংলা' : livePreview.language === 'BANGLISH' ? 'Banglish' : 'English'}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-purple-300 font-semibold">
              {livePreview.intent}
            </span>
            {livePreview.pairLabel && (
              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-semibold">
                {livePreview.pairLabel}
              </span>
            )}
            <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-semibold">
              {DATE_FILTER_OPTIONS.find((d) => d.value === livePreview.dateFilter)?.label}
            </span>
            {livePreview.indicatorLabel && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold">
                {livePreview.indicatorLabel}
              </span>
            )}
          </div>
        )}
      </form>

      {errorMsg && (
        <div className="mb-3 rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2.5 text-xs text-rose-300 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Reports Stream */}
      {reports.length === 0 && loading ? (
        <div className="bg-[#131722] border border-slate-800 rounded-2xl p-6 text-center space-y-2">
          <RefreshCw className="w-5 h-5 text-cyan-400 animate-spin mx-auto" />
          <p className="text-xs text-slate-300 font-semibold">Supabase থেকে লাইভ ডাটা বিশ্লেষণ করা হচ্ছে...</p>
        </div>
      ) : (
        <div className="space-y-4">
          {reports.map((report, reportIdx) => {
            const isCopied = copiedId === report.id;
            const filterId = reportIdx === 0 ? activeIndFilter : report.indicatorFilter;
            const visibleRows = filterId
              ? report.rows.filter((r) => r.indicatorId === filterId)
              : report.rows;
            const maxWrong = report.leaderboard[0]?.wrongCalls || 1;
            const showPerformanceCard =
              report.intent === 'PORTFOLIO_SUMMARY' ||
              report.intent === 'WIN_RATE_SUMMARY' ||
              report.intent === 'PROFIT_SUMMARY' ||
              report.intent === 'LOSS_SUMMARY';
            const showTargetCard =
              report.intent === 'TARGET_PROGRESS' || report.intent === 'ACTIVE_COUNT';
            const showBotHealthCard = report.intent === 'BOT_HEALTH';
            const showIndicatorAnalysisCard = report.intent === 'INDICATOR_ANALYSIS';
            const showTopCoinsCard = report.intent === 'TOP_COINS';
            const showCoinCard =
              (report.intent === 'PAIR_POSTMORTEM' || report.intent === 'COIN_INDICATOR') &&
              Boolean(report.coinHealth);
            const showSlAuditSection =
              report.intent === 'ALL_SL_AUDIT' ||
              report.intent === 'INDICATOR_BLAME' ||
              (report.intent === 'PAIR_POSTMORTEM' && report.totalSlLossTrades > 0);

            return (
              <section
                key={report.id}
                className="bg-[#131722] border border-slate-800/90 rounded-2xl overflow-hidden shadow-lg"
              >
                {/* Report Header + Conversational Reply */}
                <div className="p-3.5 border-b border-slate-800/80 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-400 break-words">
                        {report.language === 'BN' ? 'বাংলা' : report.language === 'BANGLISH' ? 'Banglish' : 'English'} • {report.intent} • {DATE_FILTER_OPTIONS.find((d) => d.value === report.dateFilter)?.label}
                        {report.pairFilter ? ` • ${report.pairFilter}` : ''}
                      </p>
                      <p className="text-xs text-white font-bold mt-1 leading-relaxed break-words">
                        {report.replyText || report.summaryHeadline}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyReport(report)}
                      className={`px-2.5 py-1.5 rounded-xl text-[10px] font-extrabold border flex items-center gap-1 whitespace-nowrap cursor-pointer shrink-0 transition-all ${
                        isCopied
                          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                          : 'bg-[#0B0E14] hover:bg-slate-800 border-slate-700 text-slate-200'
                      }`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Core Live Supabase Metrics Row (Fee-adjusted Net ROI & Unlimited Active Trades) */}
                  <div className="grid grid-cols-4 gap-1.5 pt-1">
                    <div className="bg-[#0B0E14] border border-cyan-500/25 rounded-xl px-2 py-1.5">
                      <p className="text-[8.5px] text-cyan-300 uppercase font-semibold">Active</p>
                      <p className="text-xs font-extrabold text-cyan-300 tabular-nums">
                        {report.liveStats.maxActiveTrades > 0
                          ? `${report.liveStats.activeCount}/${report.liveStats.maxActiveTrades}`
                          : `${report.liveStats.activeCount} (∞)`}
                      </p>
                    </div>
                    <div className="bg-[#0B0E14] border border-emerald-500/25 rounded-xl px-2 py-1.5">
                      <p className="text-[8.5px] text-emerald-300 uppercase font-semibold">+5.5% Net</p>
                      <p className="text-xs font-extrabold text-emerald-400 tabular-nums">{report.liveStats.win10Count}</p>
                    </div>
                    <div className="bg-[#0B0E14] border border-rose-500/25 rounded-xl px-2 py-1.5">
                      <p className="text-[8.5px] text-rose-300 uppercase font-semibold">SL Loss</p>
                      <p className="text-xs font-extrabold text-rose-400 tabular-nums">{report.liveStats.lossCount}</p>
                    </div>
                    <div className="bg-[#0B0E14] border border-slate-800 rounded-xl px-2 py-1.5">
                      <p className="text-[8.5px] text-slate-400 uppercase font-semibold">Win Rate</p>
                      <p className="text-xs font-extrabold text-white tabular-nums">{report.liveStats.winRatePct.toFixed(0)}%</p>
                    </div>
                  </div>
                </div>

                {/* 1. Performance & Leverage Breakdown (5x, 10x, 15x, 20x, 30x, 50x) */}
                {showPerformanceCard && (
                  <div className="p-3.5 border-b border-slate-800/80 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-extrabold text-cyan-300 flex items-center gap-1.5">
                        <BarChart3 className="w-3.5 h-3.5" />
                        <span>Leverage Breakdown (+5.5% Net ROI)</span>
                      </h2>
                      <span className="text-[10px] font-bold text-slate-400 tabular-nums">
                        Closed: {report.liveStats.closedCount} • Net: {fmtSigned(report.liveStats.totalNetRoiPct)}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {report.leverageBreakdown.map((lev) => (
                        <div
                          key={lev.leverage}
                          className={`rounded-xl p-2 border ${
                            lev.isBest
                              ? 'bg-emerald-500/10 border-emerald-400/50'
                              : 'bg-[#0B0E14] border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-extrabold text-white">{lev.leverage}x</span>
                            {lev.isBest && (
                              <span className="text-[8px] font-extrabold text-emerald-300 uppercase">BEST</span>
                            )}
                          </div>
                          <p className="text-[10px] text-slate-300 tabular-nums mt-0.5">
                            <span className="text-emerald-400 font-bold">{lev.wins}W</span> /{' '}
                            <span className="text-rose-400 font-bold">{lev.losses}L</span> /{' '}
                            <span className="text-cyan-300 font-bold">{lev.active}A</span>
                          </p>
                          <p className="text-[9px] text-slate-400 tabular-nums mt-0.5">
                            WR {lev.winRatePct}% • {fmtSigned(lev.totalNetRoiPct)}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 2. Bot Health & Capacity */}
                {showBotHealthCard && (
                  <div className="p-3.5 border-b border-slate-800/80 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-extrabold text-emerald-300 flex items-center gap-1.5">
                        <Gauge className="w-3.5 h-3.5" />
                        <span>
                          Bot Health &amp; Capacity ({report.botHealth.maxActiveTrades > 0 ? `Cap = ${report.botHealth.maxActiveTrades}` : 'Unlimited'})
                        </span>
                      </h2>
                      <span
                        className={`text-[9px] font-extrabold px-2 py-0.5 rounded border ${
                          report.botHealth.healthStatus === 'HEALTHY'
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                        }`}
                      >
                        {report.botHealth.healthStatus}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] font-semibold text-slate-300">
                        <span>
                          {report.botHealth.maxActiveTrades > 0
                            ? `Filled: ${report.botHealth.activeCount}/${report.botHealth.maxActiveTrades} (${report.botHealth.filledPct}%)`
                            : `Active: ${report.botHealth.activeCount} trades`}
                        </span>
                        <span className="text-cyan-300">
                          {report.botHealth.maxActiveTrades > 0
                            ? `Free: ${report.botHealth.freeSlots} slots`
                            : 'Cap: Unlimited'}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-emerald-400"
                          style={{
                            width: `${report.botHealth.maxActiveTrades > 0 ? Math.max(2, report.botHealth.filledPct) : report.botHealth.activeCount > 0 ? 100 : 12}%`
                          }}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[10px]">
                      <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2">
                        <p className="text-slate-500 font-semibold">Latest Signal Saved</p>
                        <p className="text-white font-bold mt-0.5">{report.botHealth.latestSignalPair || '—'}</p>
                        <p className="text-slate-400 mt-0.5">{fmtDhakaTime(report.botHealth.latestSignalAt)}</p>
                        <p className="text-cyan-300 font-semibold">{report.botHealth.latestSignalAgeText}</p>
                      </div>
                      <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2">
                        <p className="text-slate-500 font-semibold">Last DB Sync Update</p>
                        <p className="text-white font-bold mt-0.5">{report.botHealth.totalSavedSignals} signals</p>
                        <p className="text-slate-400 mt-0.5">{fmtDhakaTime(report.botHealth.latestUpdateAt)}</p>
                        <p className="text-emerald-300 font-semibold">{report.botHealth.latestUpdateAgeText}</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* 3. +5.5% Target Progress & Stop Loss Risk Alerts */}
                {showTargetCard && (
                  <div className="p-3.5 border-b border-slate-800/80 space-y-3">
                    <div>
                      <h2 className="text-xs font-extrabold text-emerald-300 flex items-center gap-1.5 mb-1.5">
                        <Target className="w-3.5 h-3.5" />
                        <span>Near +5.5% Net Target (+3.2% to +5.4%): {report.nearTpTrades.length}</span>
                      </h2>
                      {report.nearTpTrades.length === 0 ? (
                        <p className="text-[11px] text-slate-400 bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                          এই মুহূর্তে +3.2% থেকে +5.4% নেট ROI রেঞ্জে কোনো অ্যাক্টিভ ট্রেড নেই।
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {report.nearTpTrades.map((t) => (
                            <div
                              key={t.id}
                              className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-2.5 py-2 flex items-center justify-between text-[11px]"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-white truncate">
                                  {t.pair} <span className="text-[9px] text-emerald-300">{t.direction} {t.leverage}x</span>
                                </p>
                                <p className="text-[9px] text-slate-300">
                                  Entry ${fmtPrice(t.entryPrice)} → Live ${fmtPrice(t.livePrice)}
                                </p>
                              </div>
                              <span className="font-extrabold text-emerald-400 tabular-nums shrink-0">
                                {fmtSigned(t.netRoiPct)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <h2 className="text-xs font-extrabold text-rose-300 flex items-center gap-1.5 mb-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Near Stop Loss (Risk Alert): {report.nearSlTrades.length}</span>
                      </h2>
                      {report.nearSlTrades.length === 0 ? (
                        <p className="text-[11px] text-slate-400 bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5">
                          এই মুহূর্তে SL-এর কাছাকাছি কোনো ঝুঁকিপূর্ণ অ্যাক্টিভ ট্রেড নেই।
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {report.nearSlTrades.map((t) => (
                            <div
                              key={t.id}
                              className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-2.5 py-2 flex items-center justify-between text-[11px]"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-white truncate">
                                  {t.pair} <span className="text-[9px] text-rose-300">{t.direction} {t.leverage}x</span>
                                </p>
                                <p className="text-[9px] text-slate-300">
                                  Live ${fmtPrice(t.livePrice)} • SL ${fmtPrice(t.slPrice)} ({t.distanceToSlPct}% away)
                                </p>
                              </div>
                              <span className="font-extrabold text-rose-400 tabular-nums shrink-0">
                                {fmtSigned(t.netRoiPct)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {report.intent === 'ACTIVE_COUNT' && report.activeTradesSample.length > 0 && (
                      <div>
                        <h3 className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5 mb-1.5">
                          <Activity className="w-3.5 h-3.5" />
                          <span>Top Active Trades ({report.activeTradesSample.length}/{report.liveStats.activeCount})</span>
                        </h3>
                        <div className="grid grid-cols-2 gap-1.5">
                          {report.activeTradesSample.slice(0, 8).map((t) => (
                            <div
                              key={t.id}
                              className="bg-[#0B0E14] border border-slate-800 rounded-xl px-2 py-1.5 flex items-center justify-between text-[10px]"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-white truncate">{t.pair.replace('/USDT', '')}</p>
                                <p className="text-[8.5px] text-slate-400">{t.direction} {t.leverage}x</p>
                              </div>
                              <span className={`font-extrabold tabular-nums ${t.netRoiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {fmtSigned(t.netRoiPct)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 4. Coin Health Check & Raw Data Indicator Explanation */}
                {showCoinCard && report.coinHealth && (
                  <div className="p-3.5 border-b border-slate-800/80 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-extrabold text-cyan-300 flex items-center gap-1.5">
                        <Cpu className="w-3.5 h-3.5" />
                        <span>{report.coinHealth.pair} Health & Indicators</span>
                      </h2>
                      <span
                        className={`text-[9px] font-extrabold px-2 py-0.5 rounded border ${
                          report.coinHealth.isActive
                            ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                            : 'bg-slate-800 border-slate-700 text-slate-300'
                        }`}
                      >
                        {report.coinHealth.isActive ? 'ACTIVE' : 'NOT ACTIVE'}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                      <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2">
                        <p className="text-slate-500">+5.5% Wins</p>
                        <p className="text-sm font-extrabold text-emerald-400">{report.coinHealth.wins}</p>
                      </div>
                      <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2">
                        <p className="text-slate-500">SL Losses</p>
                        <p className="text-sm font-extrabold text-rose-400">{report.coinHealth.losses}</p>
                      </div>
                      <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2">
                        <p className="text-slate-500">Win Rate</p>
                        <p className="text-sm font-extrabold text-white">{report.coinHealth.winRatePct.toFixed(0)}%</p>
                      </div>
                    </div>

                    {report.coinHealth.latestIndicators && (
                      <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-2.5 space-y-2 text-[10px]">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                          <span className="font-bold text-slate-300">
                            {report.coinHealth.latestIndicators.direction} {report.coinHealth.latestIndicators.leverage}x ({report.coinHealth.latestIndicators.timeframe})
                          </span>
                          <span
                            className={`font-extrabold tabular-nums ${
                              report.coinHealth.latestIndicators.netRoiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {fmtSigned(report.coinHealth.latestIndicators.netRoiPct)}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <div><span className="text-slate-500">ADX:</span> <span className="font-bold text-white">{report.coinHealth.latestIndicators.adx ?? 'N/A'}</span></div>
                          <div><span className="text-slate-500">RSI:</span> <span className="font-bold text-white">{report.coinHealth.latestIndicators.rsi ?? 'N/A'}</span></div>
                          <div><span className="text-slate-500">Score:</span> <span className="font-bold text-amber-300">{report.coinHealth.latestIndicators.confluenceScore ?? 'N/A'}</span></div>
                          <div><span className="text-slate-500">Volume:</span> <span className="font-bold text-white">{report.coinHealth.latestIndicators.volumeText}</span></div>
                          <div><span className="text-slate-500">VWAP:</span> <span className="font-bold text-cyan-300">{report.coinHealth.latestIndicators.vwapText}</span></div>
                          <div><span className="text-slate-500">ATR:</span> <span className="font-bold text-white">{report.coinHealth.latestIndicators.atrText}</span></div>
                          <div><span className="text-slate-500">EMA:</span> <span className="font-bold text-white">{report.coinHealth.latestIndicators.emaText}</span></div>
                          <div><span className="text-slate-500">MTF:</span> <span className="font-bold text-purple-300">{report.coinHealth.latestIndicators.mtfText}</span></div>
                        </div>
                        {report.coinHealth.latestIndicators.vetoReasons.length > 0 && (
                          <p className="text-amber-300 pt-1 border-t border-slate-800">
                            Veto: {report.coinHealth.latestIndicators.vetoReasons.join(', ')}
                          </p>
                        )}
                        {report.coinHealth.latestIndicators.reasonBreakdown && (
                          <p className="text-slate-300 pt-1 border-t border-slate-800 leading-relaxed">
                            {report.coinHealth.latestIndicators.reasonBreakdown}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 5. Indicator Analysis (Target Wins vs SL Losses) */}
                {showIndicatorAnalysisCard && (
                  <div className="p-3.5 border-b border-slate-800/80 space-y-2">
                    <h2 className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5" />
                      <span>Target Wins vs SL Losses (Avg Indicators)</span>
                    </h2>
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-left text-[11px] bg-[#0B0E14]">
                        <thead className="bg-slate-900 text-slate-300 border-b border-slate-800">
                          <tr>
                            <th className="px-2.5 py-2 font-bold">Metric</th>
                            <th className="px-2.5 py-2 font-bold text-emerald-400">Wins ({report.indicatorAnalysis.wins.sampleCount})</th>
                            <th className="px-2.5 py-2 font-bold text-rose-400">SL Loss ({report.indicatorAnalysis.losses.sampleCount})</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80">
                          <tr>
                            <td className="px-2.5 py-2 text-slate-300 font-semibold">Avg ADX</td>
                            <td className="px-2.5 py-2 text-emerald-300 font-bold tabular-nums">{report.indicatorAnalysis.wins.avgAdx ?? 'N/A'}</td>
                            <td className="px-2.5 py-2 text-rose-300 font-bold tabular-nums">{report.indicatorAnalysis.losses.avgAdx ?? 'N/A'}</td>
                          </tr>
                          <tr>
                            <td className="px-2.5 py-2 text-slate-300 font-semibold">Avg RSI</td>
                            <td className="px-2.5 py-2 text-emerald-300 font-bold tabular-nums">{report.indicatorAnalysis.wins.avgRsi ?? 'N/A'}</td>
                            <td className="px-2.5 py-2 text-rose-300 font-bold tabular-nums">{report.indicatorAnalysis.losses.avgRsi ?? 'N/A'}</td>
                          </tr>
                          <tr>
                            <td className="px-2.5 py-2 text-slate-300 font-semibold">Avg Confluence</td>
                            <td className="px-2.5 py-2 text-emerald-300 font-bold tabular-nums">{report.indicatorAnalysis.wins.avgConfluence ?? 'N/A'}</td>
                            <td className="px-2.5 py-2 text-rose-300 font-bold tabular-nums">{report.indicatorAnalysis.losses.avgConfluence ?? 'N/A'}</td>
                          </tr>
                          <tr>
                            <td className="px-2.5 py-2 text-slate-300 font-semibold">Avg Vol Ratio</td>
                            <td className="px-2.5 py-2 text-emerald-300 font-bold tabular-nums">
                              {report.indicatorAnalysis.wins.avgVolRatio !== null ? `${report.indicatorAnalysis.wins.avgVolRatio}x` : 'N/A'}
                            </td>
                            <td className="px-2.5 py-2 text-rose-300 font-bold tabular-nums">
                              {report.indicatorAnalysis.losses.avgVolRatio !== null ? `${report.indicatorAnalysis.losses.avgVolRatio}x` : 'N/A'}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* 6. Top Coins Leaderboard */}
                {showTopCoinsCard && (
                  <div className="p-3.5 border-b border-slate-800/80 space-y-2">
                    <h2 className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                      <Trophy className="w-3.5 h-3.5" />
                      <span>Top Performing Coins (+5.5% Net Wins)</span>
                    </h2>
                    {report.topCoins.length === 0 ? (
                      <p className="text-[11px] text-slate-400">কোনো কয়েনের ডাটা পাওয়া যায়নি।</p>
                    ) : (
                      <div className="space-y-1.5">
                        {report.topCoins.map((c, idx) => (
                          <button
                            key={c.symbol}
                            type="button"
                            onClick={() => {
                              setQueryInput(`${c.pair.replace('/USDT', '')} kemon cholche?`);
                              void executeAudit(`${c.pair.replace('/USDT', '')} kemon cholche?`, 'ALL');
                            }}
                            className="w-full text-left bg-[#0B0E14] hover:bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between text-[11px] cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="font-bold text-white truncate">
                                {idx + 1}. {c.pair}
                              </p>
                              <p className="text-[9px] text-slate-400">
                                {c.wins}W / {c.losses}L / {c.active}A • WR {c.winRatePct}%
                              </p>
                            </div>
                            <span className={`font-extrabold tabular-nums ${c.totalNetRoiPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {fmtSigned(c.totalNetRoiPct)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* 7. SL Forensic Audit (for SL Audit / Indicator Blame intents) */}
                {showSlAuditSection && (
                  report.totalSlLossTrades === 0 ? (
                    report.emptyMessage ? (
                      <div className="p-4 text-center space-y-1">
                        <p className="text-xs font-bold text-amber-200">{report.emptyMessage}</p>
                      </div>
                    ) : null
                  ) : (
                    <div className="p-3.5 space-y-4">
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <h2 className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                            <Trophy className="w-3.5 h-3.5" />
                            <span>Top Culprit Leaderboard (Indicators)</span>
                          </h2>
                          {reportIdx === 0 && activeIndFilter && (
                            <button
                              type="button"
                              onClick={() => setActiveIndFilter(null)}
                              className="text-[10px] text-cyan-400 hover:text-cyan-300 font-semibold flex items-center gap-1 cursor-pointer"
                            >
                              <Filter className="w-3 h-3" />
                              <span>Show All</span>
                            </button>
                          )}
                        </div>

                        {report.leaderboard.length === 0 ? (
                          <p className="text-[11px] text-slate-400 bg-[#0B0E14] border border-slate-800 rounded-xl p-3">
                            এই SL ট্রেডগুলোতে কোনো <code className="text-slate-300">indicators_snapshot</code> সেভ করা নেই।
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {report.leaderboard.map((item, idx) => {
                              const widthPct = Math.max(8, Math.round((item.wrongCalls / maxWrong) * 100));
                              const isSelected = reportIdx === 0 && activeIndFilter === item.id;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => {
                                    if (reportIdx !== 0) return;
                                    setActiveIndFilter((prev) => (prev === item.id ? null : item.id));
                                  }}
                                  className={`w-full text-left rounded-xl px-3 py-2.5 border transition-colors cursor-pointer overflow-hidden ${
                                    isSelected
                                      ? 'bg-rose-500/15 border-rose-400/50'
                                      : 'bg-[#0B0E14] border-slate-800/90 hover:border-slate-700'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] mb-1 min-w-0">
                                    <span className="font-bold text-white min-w-0 truncate">
                                      {idx + 1}. {item.name}
                                    </span>
                                    <span className="font-extrabold text-rose-400 whitespace-nowrap shrink-0">
                                      {item.wrongCalls} wrong call{item.wrongCalls === 1 ? '' : 's'}
                                    </span>
                                  </div>
                                  <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                                    <div
                                      className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400"
                                      style={{ width: `${widthPct}%` }}
                                    />
                                  </div>
                                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 mt-1 text-[9px] text-slate-400 min-w-0">
                                    <span className="min-w-0 truncate">{item.samplePairs.join(', ')}</span>
                                    <span className="whitespace-nowrap shrink-0">
                                      {item.ratePct}% of SL{item.avgConfidence > 0 ? ` • Avg ${item.avgConfidence}%` : ''}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <h2 className="text-xs font-extrabold text-white">
                            Row-by-Row Forensic Audit ({visibleRows.length})
                          </h2>
                          {reportIdx === 0 && activeIndFilter && (
                            <span className="text-[10px] text-amber-300 font-semibold">
                              Filter: {SUPER_TEN_META[activeIndFilter]?.label || activeIndFilter}
                            </span>
                          )}
                        </div>

                        {visibleRows.length === 0 ? (
                          <div className="bg-[#0B0E14] border border-slate-800 rounded-xl p-3 text-xs text-slate-400 text-center">
                            এই ফিল্টারে কোনো indicator রো পাওয়া যায়নি।
                          </div>
                        ) : viewMode === 'cards' ? (
                          <div className="space-y-2.5">
                            {visibleRows.map((row) => (
                              <article
                                key={row.rowKey}
                                className="bg-[#0B0E14] border border-slate-800 rounded-xl p-3 space-y-2 text-[11px]"
                              >
                                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800/80">
                                  <div className="min-w-0">
                                    <p className="text-[9px] uppercase text-slate-500 font-semibold">Indicator Name</p>
                                    <p className="font-extrabold text-amber-300 truncate">{row.indicatorName}</p>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <p className="text-[9px] uppercase text-slate-500 font-semibold">Pair (USDT)</p>
                                    <p className="font-extrabold text-cyan-300">
                                      {row.pair}{' '}
                                      <span className="text-[9px] text-slate-400 font-semibold">
                                        ({row.timeframe})
                                      </span>
                                    </p>
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div className="bg-[#131722] border border-slate-800/80 rounded-lg p-2">
                                    <p className="text-[9px] text-slate-400 font-semibold mb-0.5">তার Decision (S/L)</p>
                                    <p className={`font-bold leading-snug ${row.direction === 'LONG' ? 'text-emerald-300' : 'text-purple-300'}`}>
                                      {row.decisionText}
                                    </p>
                                  </div>
                                  <div className="bg-[#131722] border border-rose-500/20 rounded-lg p-2">
                                    <p className="text-[9px] text-rose-300 font-semibold mb-0.5">কিন্তু হয়েছে (S/L)</p>
                                    <p className="font-bold text-rose-400 leading-snug">{row.actualOutcomeText}</p>
                                  </div>
                                </div>
                                <div className="space-y-1.5 pt-0.5">
                                  <div className="bg-slate-900/80 border border-slate-800/80 rounded-lg p-2">
                                    <p className="text-[9px] text-cyan-300 font-semibold mb-0.5">সে এই জন্য দিয়েছিল</p>
                                    <p className="text-slate-200 leading-relaxed">{row.reasonGiven}</p>
                                  </div>
                                  <div className="bg-rose-950/25 border border-rose-500/25 rounded-lg p-2">
                                    <p className="text-[9px] text-amber-300 font-semibold mb-0.5">কিন্তু আসলে এটা হয়েছে</p>
                                    <p className="text-slate-100 leading-relaxed">{row.whatReallyHappened}</p>
                                  </div>
                                </div>
                              </article>
                            ))}
                          </div>
                        ) : (
                          <div className="overflow-x-auto rounded-xl border border-slate-800">
                            <table className="w-full min-w-[780px] text-left text-[11px] bg-[#0B0E14]">
                              <thead className="bg-slate-900 text-slate-300 border-b border-slate-800">
                                <tr>
                                  <th className="px-2.5 py-2 font-bold whitespace-nowrap">Indicator Name</th>
                                  <th className="px-2.5 py-2 font-bold whitespace-nowrap">Pair (USDT)</th>
                                  <th className="px-2.5 py-2 font-bold whitespace-nowrap">তার Decision (S/L)</th>
                                  <th className="px-2.5 py-2 font-bold whitespace-nowrap">কিন্তু হয়েছে (S/L)</th>
                                  <th className="px-2.5 py-2 font-bold min-w-[180px]">সে এই জন্য দিয়েছিল</th>
                                  <th className="px-2.5 py-2 font-bold min-w-[200px]">কিন্তু আসলে এটা হয়েছে</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-800/80">
                                {visibleRows.map((row) => (
                                  <tr key={row.rowKey} className="align-top hover:bg-slate-900/50">
                                    <td className="px-2.5 py-2 font-bold text-amber-300 whitespace-nowrap">{row.indicatorName}</td>
                                    <td className="px-2.5 py-2 font-bold text-cyan-300 whitespace-nowrap">{row.pair}</td>
                                    <td className="px-2.5 py-2 font-semibold text-emerald-300 whitespace-nowrap">{row.decisionText}</td>
                                    <td className="px-2.5 py-2 font-semibold text-rose-400 whitespace-nowrap">{row.actualOutcomeText}</td>
                                    <td className="px-2.5 py-2 text-slate-200 leading-relaxed">{row.reasonGiven}</td>
                                    <td className="px-2.5 py-2 text-slate-100 leading-relaxed">{row.whatReallyHappened}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
