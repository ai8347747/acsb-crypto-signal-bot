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
  X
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
  { label: 'আজকের SL রিপোর্ট', query: 'আজকের সব SL রিপোর্ট', dateFilter: 'TODAY' },
  { label: 'Top Wrong Indicators', query: 'kon indicator beshi vul diche', dateFilter: 'ALL' },
  { label: 'Last 7 Days Loss Audit', query: 'last 7 days all sl report', dateFilter: 'LAST_7_DAYS' }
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

export const AIBotScreen: React.FC<AIBotScreenProps> = ({ setCurrentScreen }) => {
  const { allPortfolioSignals } = useSignalSync();
  const [queryInput, setQueryInput] = useState<string>('');
  const [dateFilter, setDateFilter] = useState<AIBotDateFilter>('ALL');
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

  // Auto-load initial All-Time SL audit once on first mount so screen is immediately useful
  useEffect(() => {
    void executeAudit('all sl report', 'ALL');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = queryInput.trim();
    if (!trimmed) {
      void executeAudit('all sl report', dateFilter);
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
              AIBot SL Forensics
            </h1>
            <p className="text-[10px] text-slate-400 flex items-center gap-1 truncate">
              <Database className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>Supabase Read-Only • Asia/Dhaka</span>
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

      {/* Quick Action Bar */}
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
            <span>Generate All SL Audit Report</span>
          </button>
        </div>

        {/* Quick Prompt Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={loading}
              onClick={() => {
                setQueryInput(chip.query);
                void executeAudit(chip.query, chip.dateFilter);
              }}
              className="px-2.5 py-1 rounded-lg bg-[#0B0E14] hover:bg-slate-800/90 border border-slate-700/70 text-[10px] font-semibold text-cyan-300 whitespace-nowrap cursor-pointer shrink-0 transition-colors"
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
            placeholder='জিজ্ঞাসা করুন: "ajke sob sl report" বা "trx/usd keno sl hit korlo"'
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

        {/* Live Intent Preview (100% Free Local Parser) */}
        {livePreview && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[10px] text-slate-400">
            <span className="text-slate-500">Detected:</span>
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
          <p className="text-xs text-slate-300 font-semibold">Supabase থেকে সেভ করা SL ট্রেড বিশ্লেষণ করা হচ্ছে...</p>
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

            return (
              <section
                key={report.id}
                className="bg-[#131722] border border-slate-800/90 rounded-2xl overflow-hidden shadow-lg"
              >
                {/* Report Header + One-Click Copy Full Report */}
                <div className="p-3.5 border-b border-slate-800/80 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-400 break-words">
                        {report.intent} • {DATE_FILTER_OPTIONS.find((d) => d.value === report.dateFilter)?.label}
                        {report.pairFilter ? ` • ${report.pairFilter}` : ''}
                      </p>
                      <p className="text-xs text-white font-bold mt-0.5 leading-snug break-words">
                        {report.summaryHeadline}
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
                          <span>Copied! ✅</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Full Report</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Compact DB Metrics Row */}
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="bg-[#0B0E14] border border-slate-800 rounded-xl px-2.5 py-1.5">
                      <p className="text-[9px] text-slate-400 uppercase font-semibold">Scanned</p>
                      <p className="text-sm font-extrabold text-white">{report.totalDbTradesScanned}</p>
                    </div>
                    <div className="bg-[#0B0E14] border border-rose-500/25 rounded-xl px-2.5 py-1.5">
                      <p className="text-[9px] text-rose-300 uppercase font-semibold">SL-Hit Loss</p>
                      <p className="text-sm font-extrabold text-rose-400">{report.totalSlLossTrades}</p>
                    </div>
                    <div className="bg-[#0B0E14] border border-emerald-500/25 rounded-xl px-2.5 py-1.5">
                      <p className="text-[9px] text-emerald-300 uppercase font-semibold">10%+ Excl.</p>
                      <p className="text-sm font-extrabold text-emerald-400">{report.totalLocked10Excluded}</p>
                    </div>
                  </div>

                  {report.usingFallbackTable && (
                    <p className="text-[10px] text-slate-500 leading-tight">
                      Source: saved <code className="text-slate-400">signals_history</code> records (read-only).
                    </p>
                  )}
                </div>

                {/* Empty State (Exact Bengali message, zero mock data) */}
                {report.emptyMessage || report.totalSlLossTrades === 0 ? (
                  <div className="p-6 text-center space-y-1.5">
                    <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
                    <p className="text-sm font-bold text-amber-200">
                      এই ফিল্টারে কোনো সেভ করা SL-hit ট্রেড পাওয়া যায়নি
                    </p>
                    <p className="text-[11px] text-slate-400">
                      অন্য তারিখ বা পেয়ার সিলেক্ট করে আবার চেষ্টা করুন (যেমন: All Time)।
                    </p>
                  </div>
                ) : (
                  <div className="p-3.5 space-y-4">
                    {/* 1. Top Culprit Leaderboard */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <h2 className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                          <Trophy className="w-3.5 h-3.5" />
                          <span>Top Culprit Leaderboard (SUPER TEN)</span>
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

                    {/* 2. Row-by-Row Audit Cards / Table */}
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
                                  <p className="text-[9px] text-slate-400 font-semibold mb-0.5">
                                    তার Decision (S/L)
                                  </p>
                                  <p
                                    className={`font-bold leading-snug ${
                                      row.direction === 'LONG' ? 'text-emerald-300' : 'text-purple-300'
                                    }`}
                                  >
                                    {row.decisionText}
                                  </p>
                                </div>
                                <div className="bg-[#131722] border border-rose-500/20 rounded-lg p-2">
                                  <p className="text-[9px] text-rose-300 font-semibold mb-0.5">
                                    কিন্তু হয়েছে (S/L)
                                  </p>
                                  <p className="font-bold text-rose-400 leading-snug">
                                    {row.actualOutcomeText}
                                  </p>
                                </div>
                              </div>

                              <div className="space-y-1.5 pt-0.5">
                                <div className="bg-slate-900/80 border border-slate-800/80 rounded-lg p-2">
                                  <p className="text-[9px] text-cyan-300 font-semibold mb-0.5">
                                    সে এই জন্য দিয়েছিল
                                  </p>
                                  <p className="text-slate-200 leading-relaxed">{row.reasonGiven}</p>
                                </div>
                                <div className="bg-rose-950/25 border border-rose-500/25 rounded-lg p-2">
                                  <p className="text-[9px] text-amber-300 font-semibold mb-0.5">
                                    কিন্তু আসলে এটা হয়েছে
                                  </p>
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
                                  <td className="px-2.5 py-2 font-bold text-amber-300 whitespace-nowrap">
                                    {row.indicatorName}
                                  </td>
                                  <td className="px-2.5 py-2 font-bold text-cyan-300 whitespace-nowrap">
                                    {row.pair}
                                  </td>
                                  <td className="px-2.5 py-2 font-semibold text-emerald-300 whitespace-nowrap">
                                    {row.decisionText}
                                  </td>
                                  <td className="px-2.5 py-2 font-semibold text-rose-400 whitespace-nowrap">
                                    {row.actualOutcomeText}
                                  </td>
                                  <td className="px-2.5 py-2 text-slate-200 leading-relaxed">
                                    {row.reasonGiven}
                                  </td>
                                  <td className="px-2.5 py-2 text-slate-100 leading-relaxed">
                                    {row.whatReallyHappened}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
