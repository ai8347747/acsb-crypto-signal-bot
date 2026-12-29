import React, { useEffect, useState, useCallback } from 'react';
import { Cpu, RefreshCw } from 'lucide-react';

export interface PythonEngineStatus {
  online: boolean;
  host: string;
  url: string;
  engine: string | null;
  hmmlearn: boolean | null;
  latencyMs: number | null;
  checkedAt: number | null;
  fallbackActive: boolean;
  error: string | null;
  upstreamErrorDetail?: string | null;
}

interface PythonEngineStatusBadgeProps {
  compact?: boolean;
  externalStatus?: PythonEngineStatus | null;
  livePingMs?: number | null;
  lastSyncedLabel?: string | null;
}

export const PythonEngineStatusBadge: React.FC<PythonEngineStatusBadgeProps> = ({
  compact = false,
  externalStatus = null,
  livePingMs = null,
  lastSyncedLabel = null
}) => {
  const [status, setStatus] = useState<PythonEngineStatus | null>(externalStatus);
  const [checking, setChecking] = useState<boolean>(!externalStatus);

  const fetchStatus = useCallback(async (_forceRefresh = false) => {
    setChecking(true);
    const t0 = performance.now();
    try {
      const res = await fetch('/api/healthz', { cache: 'no-store' });
      const latencyMs = Math.round(performance.now() - t0);
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; scannerRunning?: boolean; activeSignals?: number };
        setStatus({
          online: Boolean(data?.ok),
          host: 'Classic Scanner',
          url: '/api/healthz',
          engine: 'CLASSIC_SCANNER_WORKER',
          hmmlearn: null,
          latencyMs,
          checkedAt: Date.now(),
          fallbackActive: false,
          error: null
        });
      }
    } catch {
      setStatus({
        online: false,
        host: 'Classic Scanner',
        url: '/api/healthz',
        engine: 'CLASSIC_SCANNER_WORKER',
        hmmlearn: null,
        latencyMs: null,
        checkedAt: Date.now(),
        fallbackActive: false,
        error: 'Status check failed'
      });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (externalStatus) {
      setStatus(externalStatus);
      setChecking(false);
    }
  }, [externalStatus]);

  useEffect(() => {
    fetchStatus(false);
    const timer = setInterval(() => fetchStatus(false), 15_000);
    return () => clearInterval(timer);
  }, [fetchStatus]);

  const isOnline = Boolean(status?.online);
  const effectiveLatency =
    livePingMs !== null && Number.isFinite(livePingMs) && livePingMs >= 0
      ? Math.round(livePingMs)
      : status?.latencyMs;
  const latencyLabel = effectiveLatency !== null && effectiveLatency !== undefined ? `${effectiveLatency}ms` : '--';

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => fetchStatus(true)}
        title="Classic Scanner Engine (5x • +5.5% Net TP / -8.0% Net SL) — Tap to refresh"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10px] font-mono font-bold transition-colors cursor-pointer ${
          checking && !status
            ? 'bg-slate-800/70 border-slate-700 text-slate-300'
            : isOnline
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20'
        }`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
            checking && !status ? 'bg-slate-400 animate-pulse' : isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
          }`}
        />
        <Cpu className="w-3 h-3 shrink-0" />
        <span className="truncate max-w-[185px]">
          {checking && !status
            ? 'Classic Scanner: Checking...'
            : isOnline
            ? `Classic Scanner Live (${latencyLabel})`
            : 'Classic Scanner: Reconnecting'}
        </span>
        {checking && <RefreshCw className="w-2.5 h-2.5 animate-spin shrink-0 opacity-75" />}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => fetchStatus(true)}
      title="Tap to refresh Classic Scanner status (5x • +5.5% Net TP / -8.0% Net SL)"
      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-[10px] font-mono transition-colors cursor-pointer ${
        checking && !status
          ? 'bg-[#111827] border-slate-800 text-slate-300'
          : isOnline
          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/15'
          : 'bg-amber-500/10 border-amber-500/25 text-amber-300 hover:bg-amber-500/15'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            checking && !status ? 'bg-slate-400 animate-pulse' : isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
          }`}
        />
        <Cpu className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate font-bold">
          {checking && !status
            ? 'Checking Classic Scanner...'
            : isOnline
            ? `Classic Scanner Live • +5.5% Net TP / -8.0% SL${lastSyncedLabel ? ` • ${lastSyncedLabel}` : ''}`
            : 'Classic Scanner Reconnecting...'}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 tabular-nums font-bold">
        <span>{effectiveLatency !== null && effectiveLatency !== undefined ? latencyLabel : checking ? 'PING' : 'LIVE'}</span>
        <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} />
      </div>
    </button>
  );
};
