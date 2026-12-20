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

  const fetchStatus = useCallback(async (forceRefresh = false) => {
    setChecking(true);
    try {
      const res = await fetch(`/api/python-engine/status${forceRefresh ? '?refresh=1' : ''}`);
      if (res.ok) {
        const data = (await res.json()) as PythonEngineStatus;
        setStatus(data);
      }
    } catch {
      setStatus((prev) => ({
        online: false,
        host: prev?.host || 'acsb-crypto-signal-bot.onrender.com',
        url: prev?.url || 'https://acsb-crypto-signal-bot.onrender.com',
        engine: null,
        hmmlearn: null,
        latencyMs: null,
        checkedAt: Date.now(),
        fallbackActive: true,
        error: 'Status check failed'
      }));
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
  const hostLabel = status?.host || 'acsb-crypto-signal-bot.onrender.com';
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
        title={`Python FastAPI Quant Engine (${hostLabel}) — Tap to ping`}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10px] font-mono font-bold transition-colors cursor-pointer ${
          isOnline
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
            : checking && !status
            ? 'bg-slate-800/70 border-slate-700 text-slate-300'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20'
        }`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
            isOnline ? 'bg-emerald-400 animate-pulse' : checking && !status ? 'bg-slate-400 animate-pulse' : 'bg-amber-400'
          }`}
        />
        <Cpu className="w-3 h-3 shrink-0" />
        <span className="truncate max-w-[175px]">
          {checking && !status
            ? 'Quant Engine: Checking...'
            : isOnline
            ? `Python Quant: Live (${latencyLabel})`
            : 'Python Quant: TS Backup'}
        </span>
        {checking && <RefreshCw className="w-2.5 h-2.5 animate-spin shrink-0 opacity-75" />}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => fetchStatus(true)}
      title={`Tap to refresh health check for ${hostLabel}`}
      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-[10px] font-mono transition-colors cursor-pointer ${
        isOnline
          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/15'
          : checking && !status
          ? 'bg-[#111827] border-slate-800 text-slate-300'
          : 'bg-amber-500/10 border-amber-500/25 text-amber-300 hover:bg-amber-500/15'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            isOnline ? 'bg-emerald-400 animate-pulse' : checking && !status ? 'bg-slate-400 animate-pulse' : 'bg-amber-400'
          }`}
        />
        <Cpu className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate font-bold">
          {checking && !status
            ? `Connecting to ${hostLabel}...`
            : isOnline
            ? `Python Quant Live • ${hostLabel}${lastSyncedLabel ? ` • ${lastSyncedLabel}` : ''}`
            : `Python Quant Offline (${status?.error || 'Standby'}) • TS Backup Active`}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 tabular-nums font-bold">
        <span>{isOnline ? latencyLabel : checking ? 'PING' : 'RETRY'}</span>
        <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} />
      </div>
    </button>
  );
};
