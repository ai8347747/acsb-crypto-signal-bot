import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ArrowDownRight,
  Sliders,
  Send,
  ShieldAlert,
  Activity
} from 'lucide-react';
import {
  type GoshaBlockConfig,
  type GoshaBlockResult,
  type OscillatorSnapshot,
  type DeltaRiverFeatureFlags
} from '../../engine/deltaRiverEngine';
import { formatDynamicPrice } from '../../context/SignalSyncContext';

interface Props {
  symbol: string;
  timeframe: string;
  livePrice: number;
  flags: DeltaRiverFeatureFlags;
  gosha: GoshaBlockResult;
  goshaConfig: GoshaBlockConfig;
  onChangeGoshaConfig: (next: GoshaBlockConfig) => void;
  oscillators: OscillatorSnapshot;
  onOpenTicket: (side: 'LONG' | 'SHORT') => void;
}

const SIGN_SHORT_NAMES: Record<number, string> = {
  1: '1. 5-Bar Trend',
  2: '2. Peak Volume',
  3: '3. Init > Opp Vol',
  4: '4. Engulfing',
  5: '5. Pin / Hammer',
  6: '6. Divergence',
  7: '7. CCI Extreme',
  8: '8. Impulse FVG',
  9: '9. Cluster Delta',
  10: '10. ZigZag Extreme',
  11: '11. Zoner S/D',
  12: '12. DOM Wall'
};

export const DeltaRiverGoshaProPanel: React.FC<Props> = ({
  symbol,
  timeframe,
  livePrice,
  flags,
  gosha,
  goshaConfig,
  onChangeGoshaConfig,
  oscillators,
  onOpenTicket
}) => {
  const [showSettings, setShowSettings] = useState(false);
  const [tgFeedback, setTgFeedback] = useState<string | null>(null);
  const [activeOscView, setActiveOscView] = useState<'RSI' | 'CCI' | 'MACD' | 'STOCH'>('CCI');
  const oscCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Render selected Basement Oscillator canvas (RSI / CCI / MACD / Stochastic)
  useEffect(() => {
    const canvas = oscCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const series =
      activeOscView === 'RSI'
        ? oscillators.rsi.slice(-70)
        : activeOscView === 'CCI'
        ? oscillators.cci.slice(-70)
        : activeOscView === 'MACD'
        ? oscillators.macdHist.slice(-70)
        : oscillators.stochK.slice(-70);
    if (series.length < 2) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 360;
    const h = 108;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#080C12';
    ctx.fillRect(0, 0, w, h);

    const minV = Math.min(...series, activeOscView === 'CCI' ? -120 : activeOscView === 'MACD' ? 0 : 20);
    const maxV = Math.max(...series, activeOscView === 'CCI' ? 120 : activeOscView === 'MACD' ? 0 : 80);
    const span = Math.max(maxV - minV, 1e-6);
    const yOf = (v: number) => h - 10 - ((v - minV) / span) * (h - 20);

    // Reference threshold bands
    const drawBand = (val: number, color: string) => {
      if (val < minV || val > maxV) return;
      const y = yOf(val);
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    if (activeOscView === 'RSI') {
      drawBand(70, 'rgba(244,63,94,0.35)');
      drawBand(30, 'rgba(16,185,129,0.35)');
    } else if (activeOscView === 'CCI') {
      drawBand(goshaConfig.cciThreshold, 'rgba(244,63,94,0.35)');
      drawBand(-goshaConfig.cciThreshold, 'rgba(16,185,129,0.35)');
      drawBand(0, 'rgba(148,163,184,0.2)');
    } else if (activeOscView === 'STOCH') {
      drawBand(80, 'rgba(244,63,94,0.35)');
      drawBand(20, 'rgba(16,185,129,0.35)');
    } else {
      drawBand(0, 'rgba(148,163,184,0.3)');
    }

    if (activeOscView === 'MACD') {
      const zeroY = yOf(0);
      const barW = Math.max(2, (w / series.length) * 0.65);
      series.forEach((v, idx) => {
        const x = (idx / Math.max(1, series.length - 1)) * (w - barW);
        const y = yOf(v);
        ctx.fillStyle = v >= 0 ? 'rgba(16,185,129,0.85)' : 'rgba(244,63,94,0.85)';
        ctx.fillRect(x, Math.min(y, zeroY), barW, Math.max(1.5, Math.abs(y - zeroY)));
      });
    } else {
      ctx.strokeStyle = activeOscView === 'CCI' ? '#F59E0B' : activeOscView === 'RSI' ? '#38BDF8' : '#A855F7';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      series.forEach((v, idx) => {
        const x = (idx / Math.max(1, series.length - 1)) * w;
        const y = yOf(v);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      if (activeOscView === 'STOCH') {
        const dSeries = oscillators.stochD.slice(-70);
        ctx.strokeStyle = '#94A3B8';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        dSeries.forEach((v, idx) => {
          const x = (idx / Math.max(1, dSeries.length - 1)) * w;
          const y = yOf(v);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
    }
  }, [activeOscView, oscillators, goshaConfig.cciThreshold]);

  const toggleStopSign = (id: number) => {
    const exists = goshaConfig.stopSignIds.includes(id);
    const next = exists
      ? goshaConfig.stopSignIds.filter((s) => s !== id)
      : [...goshaConfig.stopSignIds, id].sort((a, b) => a - b);
    onChangeGoshaConfig({ ...goshaConfig, stopSignIds: next });
  };

  const handleDispatchGoshaTg = async () => {
    const sig = gosha.latestSignal;
    if (!sig) return;
    setTgFeedback('Sending Gosha PRO alert...');
    try {
      const resp = await fetch('/api/telegram/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text:
            `<b>DeltaRiver GOSHA PRO Signal</b>\n` +
            `<b>${symbol}</b> (${timeframe.toUpperCase()}) · $${formatDynamicPrice(sig.price)}\n` +
            `<code>${sig.formattedLabel}</code>\n` +
            `<i>LIVE SIGNAL MODE · Exchange Auto: OFF</i>`,
          parse_mode: 'HTML',
          disable_notification: true
        })
      });
      const json = await resp.json().catch(() => ({}));
      setTgFeedback(
        resp.ok && json?.ok !== false
          ? 'Gosha PRO signal sent to Telegram (silent).'
          : json?.error || 'Telegram not configured on server.'
      );
    } catch {
      setTgFeedback('Network error dispatching Telegram alert.');
    }
  };

  const latest = gosha.latestSignal;

  return (
    <div className="space-y-3">
      {/* 1. Paid GOSHA Functional Block */}
      {flags.goshaProBlock ? (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-white">Gosha PRO Signal Block</h3>
              <div className="text-[10px] text-slate-400 font-mono">
                Absorption & Dontwanter · 12-Sign Confluence · {gosha.signals.length} hits
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className="px-2.5 py-1 rounded-lg bg-[#080C12] border border-slate-700 text-[10px] font-semibold text-slate-200 hover:text-white flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Sliders className="w-3 h-3" />
              {showSettings ? 'Hide Params' : 'Params & STOP'}
            </button>
          </div>

          {showSettings && (
            <div className="bg-[#080C12] border border-slate-800 rounded-lg p-2.5 space-y-2.5 text-[10px]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="space-y-1 text-slate-400">
                  <span>Calc Depth ({goshaConfig.minCalcDepth})</span>
                  <input
                    type="number"
                    min={15}
                    max={150}
                    value={goshaConfig.minCalcDepth}
                    onChange={(e) =>
                      onChangeGoshaConfig({
                        ...goshaConfig,
                        minCalcDepth: Math.max(15, Math.min(150, Number(e.target.value) || 40))
                      })
                    }
                    className="w-full bg-[#0F1622] border border-slate-700 rounded px-2 py-1 text-white font-mono tabular-nums"
                  />
                </label>
                <label className="space-y-1 text-slate-400">
                  <span>Engulf Allow %</span>
                  <input
                    type="number"
                    min={30}
                    max={100}
                    step={5}
                    value={goshaConfig.absorptionAllowancePct}
                    onChange={(e) =>
                      onChangeGoshaConfig({
                        ...goshaConfig,
                        absorptionAllowancePct: Math.max(30, Math.min(100, Number(e.target.value) || 80))
                      })
                    }
                    className="w-full bg-[#0F1622] border border-slate-700 rounded px-2 py-1 text-white font-mono tabular-nums"
                  />
                </label>
                <label className="space-y-1 text-slate-400">
                  <span>CCI Threshold</span>
                  <select
                    value={goshaConfig.cciThreshold}
                    onChange={(e) =>
                      onChangeGoshaConfig({ ...goshaConfig, cciThreshold: Number(e.target.value) || 90 })
                    }
                    className="w-full bg-[#0F1622] border border-slate-700 rounded px-2 py-1 text-white font-mono tabular-nums"
                  >
                    <option value={90}>±90</option>
                    <option value={105}>±105</option>
                    <option value={121}>±121</option>
                  </select>
                </label>
                <label className="space-y-1 text-slate-400">
                  <span>Min Prob %</span>
                  <input
                    type="number"
                    min={25}
                    max={95}
                    step={5}
                    value={goshaConfig.minProbabilityPct}
                    onChange={(e) =>
                      onChangeGoshaConfig({
                        ...goshaConfig,
                        minProbabilityPct: Math.max(25, Math.min(95, Number(e.target.value) || 50))
                      })
                    }
                    className="w-full bg-[#0F1622] border border-slate-700 rounded px-2 py-1 text-white font-mono tabular-nums"
                  />
                </label>
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-800">
                <div className="text-slate-300 font-semibold flex items-center gap-1">
                  <ShieldAlert className="w-3 h-3 text-amber-400" />
                  Mandatory STOP Conditions (Cancels signal if unchecked sign fails)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1">
                  {Object.entries(SIGN_SHORT_NAMES).map(([idStr, name]) => {
                    const id = Number(idStr);
                    const checked = goshaConfig.stopSignIds.includes(id);
                    return (
                      <label
                        key={id}
                        className={`flex items-center gap-1.5 px-1.5 py-1 rounded border cursor-pointer ${
                          checked
                            ? 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                            : 'bg-[#0F1622] border-slate-800 text-slate-400'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleStopSign(id)}
                          className="accent-amber-400"
                        />
                        <span className="truncate">{name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Summary Strip */}
          <div className="grid grid-cols-3 gap-2 text-[10px] font-mono tabular-nums bg-[#080C12] border border-slate-800 rounded-lg p-2">
            <div>
              <div className="text-slate-400">BUY Signals</div>
              <div className="text-emerald-400 font-bold">{gosha.buyCount}</div>
            </div>
            <div>
              <div className="text-slate-400">SELL Signals</div>
              <div className="text-rose-400 font-bold">{gosha.sellCount}</div>
            </div>
            <div>
              <div className="text-slate-400">STOP Filtered</div>
              <div className="text-amber-300 font-bold">{gosha.cancelledCount}</div>
            </div>
          </div>

          {latest ? (
            <div className="bg-[#080C12] border border-slate-800 rounded-lg p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {latest.side === 'BUY' ? (
                    <ArrowUpRight className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <ArrowDownRight className="w-4 h-4 text-rose-400 shrink-0" />
                  )}
                  <span
                    className={`text-xs font-bold font-mono truncate ${
                      latest.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {latest.formattedLabel}
                  </span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 shrink-0 tabular-nums">
                  ${formatDynamicPrice(latest.price)}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1 text-[9px] font-mono">
                {latest.signs.map((s) => (
                  <div
                    key={s.id}
                    title={s.detail}
                    className={`px-1.5 py-1 rounded border flex items-center justify-between gap-1 ${
                      s.passed
                        ? 'bg-emerald-950/20 border-emerald-500/30 text-emerald-300'
                        : 'bg-[#0F1622] border-slate-800 text-slate-500'
                    }`}
                  >
                    <span className="truncate">
                      {s.id}. {s.name}
                    </span>
                    <span className="shrink-0 font-bold">
                      {s.isStopCondition ? 'STOP' : s.passed ? 'OK' : '--'}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenTicket(latest.side === 'BUY' ? 'LONG' : 'SHORT')}
                  className={`flex-1 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer ${
                    latest.side === 'BUY'
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                  }`}
                >
                  Open Simulated {latest.side === 'BUY' ? 'LONG' : 'SHORT'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDispatchGoshaTg()}
                  className="px-2.5 py-1.5 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Send className="w-3 h-3" />
                  TG
                </button>
              </div>
              {tgFeedback && <div className="text-[10px] font-mono text-sky-300">{tgFeedback}</div>}
            </div>
          ) : (
            <div className="bg-[#080C12] border border-slate-800 rounded-lg py-6 px-3 text-center text-[11px] text-slate-400">
              No Gosha Absorption or Dontwanter signal passed {goshaConfig.minProbabilityPct}% probability + STOP conditions in current {goshaConfig.minCalcDepth}-bar window.
            </div>
          )}

          {gosha.signals.length > 1 && (
            <div className="space-y-1 max-h-40 overflow-y-auto font-mono tabular-nums text-[10px]">
              <div className="text-slate-400 font-sans font-semibold">Recent Gosha Signal Log</div>
              {gosha.signals.slice(1, 10).map((sig) => (
                <div
                  key={sig.id}
                  className="bg-[#080C12] border border-slate-800 rounded px-2 py-1 flex items-center justify-between gap-2"
                >
                  <span className={sig.side === 'BUY' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    {sig.formattedLabel}
                  </span>
                  <span className="text-slate-400 shrink-0">
                    {new Date(sig.time).toISOString().slice(11, 16)}Z
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-4 text-center text-xs text-slate-400">
          Gosha PRO Block is disabled in feature flags. Enable &ldquo;Gosha PRO&rdquo; from the settings icon above.
        </div>
      )}

      {/* 2. Official Basement Oscillators & Divergences (MACD, CCI, RSI, Stochastic) */}
      {flags.basementOscillators && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <Activity className="w-3.5 h-3.5 text-sky-400" />
              Basement Oscillators & Divergences
            </div>
            <div className="flex items-center gap-1 bg-[#080C12] p-0.5 rounded-lg border border-slate-800">
              {(['CCI', 'RSI', 'MACD', 'STOCH'] as const).map((osc) => (
                <button
                  key={osc}
                  type="button"
                  onClick={() => setActiveOscView(osc)}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold cursor-pointer ${
                    activeOscView === osc ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {osc}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1.5 text-[10px] font-mono tabular-nums bg-[#080C12] border border-slate-800 rounded-lg p-2">
            <div>
              <div className="text-slate-400">CCI (14)</div>
              <div className={oscillators.latest.cci >= 90 ? 'text-rose-400 font-bold' : oscillators.latest.cci <= -90 ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
                {oscillators.latest.cci.toFixed(1)}
              </div>
            </div>
            <div>
              <div className="text-slate-400">RSI (14)</div>
              <div className={oscillators.latest.rsi >= 70 ? 'text-rose-400 font-bold' : oscillators.latest.rsi <= 30 ? 'text-emerald-400 font-bold' : 'text-sky-300 font-bold'}>
                {oscillators.latest.rsi.toFixed(1)}
              </div>
            </div>
            <div>
              <div className="text-slate-400">MACD Hist</div>
              <div className={oscillators.latest.macdHist >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {oscillators.latest.macdHist >= 0 ? '+' : ''}
                {livePrice >= 10 ? oscillators.latest.macdHist.toFixed(3) : oscillators.latest.macdHist.toFixed(6)}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Stoch %K/%D</div>
              <div className="text-purple-300 font-bold">
                {oscillators.latest.stochK.toFixed(0)}/{oscillators.latest.stochD.toFixed(0)}
              </div>
            </div>
          </div>

          {oscillators.rsi.length < 5 ? (
            <div className="h-[108px] rounded-lg border border-slate-800/80 bg-[#080C12] flex items-center justify-center text-[11px] font-mono text-slate-500">
              Awaiting candle buffer for oscillator computation...
            </div>
          ) : (
            <canvas ref={oscCanvasRef} className="w-full h-[108px] rounded-lg border border-slate-800/80 block" />
          )}

          <div className="space-y-1 pt-1 border-t border-slate-800/80">
            <div className="text-[10px] font-semibold text-slate-300">
              ZigZag Oscillator Divergences (MACD / CCI / RSI / Stoch)
            </div>
            {oscillators.divergences.length === 0 ? (
              <div className="text-[10px] text-slate-500">
                No active oscillator divergence across current ZigZag swings.
              </div>
            ) : (
              oscillators.divergences.map((d, idx) => (
                <div
                  key={`${d.indicator}-${idx}`}
                  className="flex items-center justify-between gap-2 text-[10px] font-mono bg-[#080C12] border border-slate-800 rounded px-2 py-1"
                >
                  <span className={d.direction === 'BULLISH' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    {d.indicator} {d.direction}
                  </span>
                  <span className="text-slate-400 truncate">{d.detail}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
