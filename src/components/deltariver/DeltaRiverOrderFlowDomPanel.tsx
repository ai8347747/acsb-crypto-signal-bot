import React, { useEffect, useRef, useState } from 'react';
import {
  OrderFlowAnalysisResult,
  DomAnalysisResult,
  ClusterAnalysisResult,
  DeltaRiverFeatureFlags,
  type AutoZonerFibResult,
  type TimeAndSalesSummary
} from '../../engine/deltaRiverEngine';
import type { DomHistoryFrame } from '../../hooks/useDeltaRiverFeed';
import { formatDynamicPrice } from '../../context/SignalSyncContext';

interface Props {
  orderFlow: OrderFlowAnalysisResult;
  dom: DomAnalysisResult;
  domHistory: DomHistoryFrame[];
  cluster: ClusterAnalysisResult;
  flags: DeltaRiverFeatureFlags;
  isStale: boolean;
  feedSource: string;
  zigZagReversalPct: number;
  onChangeZigZagPct: (v: number) => void;
  bigTradeMinUsd: number;
  onChangeBigTradeMinUsd: (v: number) => void;
  autoZonerFib?: AutoZonerFibResult | null;
  timeAndSales?: TimeAndSalesSummary;
  tapeMinUsd?: number;
  onChangeTapeMinUsd?: (v: number) => void;
}

export const DeltaRiverOrderFlowDomPanel: React.FC<Props> = ({
  orderFlow,
  dom,
  domHistory,
  cluster,
  flags,
  isStale,
  feedSource,
  zigZagReversalPct,
  onChangeZigZagPct,
  bigTradeMinUsd,
  onChangeBigTradeMinUsd,
  autoZonerFib,
  timeAndSales,
  tapeMinUsd = 0,
  onChangeTapeMinUsd
}) => {
  const heatmapRef = useRef<HTMLCanvasElement | null>(null);
  const cvdRef = useRef<HTMLCanvasElement | null>(null);
  const [tapeExpanded, setTapeExpanded] = useState(true);

  // Render Cumulative Delta (CVD) Canvas
  useEffect(() => {
    const canvas = cvdRef.current;
    if (!canvas || orderFlow.cvdSeries.length < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 360;
    const h = 128;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#080C12';
    ctx.fillRect(0, 0, w, h);

    const pts = orderFlow.cvdSeries.slice(-90);
    const min = Math.min(...pts.map((p) => p.cvd));
    const max = Math.max(...pts.map((p) => p.cvd));
    const span = Math.max(max - min, 1e-6);

    // Zero baseline if in range
    if (min <= 0 && max >= 0) {
      const zy = h - 12 - ((0 - min) / span) * (h - 24);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, zy);
      ctx.lineTo(w, zy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const rising = pts[pts.length - 1].cvd >= pts[0].cvd;
    ctx.strokeStyle = rising ? '#10B981' : '#F43F5E';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = (i / Math.max(1, pts.length - 1)) * w;
      const y = h - 12 - ((p.cvd - min) / span) * (h - 24);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Label bounds
    ctx.fillStyle = '#94A3B8';
    ctx.font = '10px monospace';
    ctx.fillText(`CVD High ${max.toFixed(1)}`, 6, 12);
    ctx.fillText(`CVD Low ${min.toFixed(1)}`, 6, h - 4);
  }, [orderFlow.cvdSeries]);

  // Render Liquidity Heatmap Canvas from DOM History
  useEffect(() => {
    const canvas = heatmapRef.current;
    if (!canvas || domHistory.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 360;
    const h = 150;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#080C12';
    ctx.fillRect(0, 0, w, h);

    let minP = Infinity;
    let maxP = -Infinity;
    let maxQ = 0;
    for (const frame of domHistory) {
      for (const [p, q] of frame.bids) {
        if (p < minP) minP = p;
        if (p > maxP) maxP = p;
        if (q > maxQ) maxQ = q;
      }
      for (const [p, q] of frame.asks) {
        if (p < minP) minP = p;
        if (p > maxP) maxP = p;
        if (q > maxQ) maxQ = q;
      }
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxQ <= 0) return;
    const spanP = Math.max(maxP - minP, minP * 0.0005);
    const colW = w / Math.max(1, domHistory.length);

    domHistory.forEach((frame, colIdx) => {
      const x = colIdx * colW;
      for (const [p, q] of frame.bids) {
        const y = h - ((p - minP) / spanP) * h;
        const alpha = Math.min(0.95, 0.1 + (q / maxQ) * 0.85);
        ctx.fillStyle = `rgba(16, 185, 129, ${alpha.toFixed(2)})`;
        ctx.fillRect(x, y - 3, colW + 1, 5);
      }
      for (const [p, q] of frame.asks) {
        const y = h - ((p - minP) / spanP) * h;
        const alpha = Math.min(0.95, 0.1 + (q / maxQ) * 0.85);
        ctx.fillStyle = `rgba(244, 63, 94, ${alpha.toFixed(2)})`;
        ctx.fillRect(x, y - 3, colW + 1, 5);
      }
      // Mid-price trace line
      const mid = (frame.bestBid + frame.bestAsk) / 2;
      const my = h - ((mid - minP) / spanP) * h;
      ctx.fillStyle = '#FBBF24';
      ctx.fillRect(x, my - 1, Math.max(2, colW), 2);
    });

    ctx.fillStyle = '#E2E8F0';
    ctx.font = '10px monospace';
    ctx.fillText(`$${formatDynamicPrice(maxP)}`, 6, 12);
    ctx.fillText(`$${formatDynamicPrice(minP)}`, 6, h - 4);
  }, [domHistory]);

  return (
    <div className="space-y-4">
      {/* C. Cumulative Delta & Divergences */}
      {flags.cumulativeDelta && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <h3 className="font-semibold text-white">Cumulative Delta (CVD)</h3>
            <span className="font-mono tabular-nums text-[10px]">
              <span className={orderFlow.cvdTrend === 'RISING' ? 'text-emerald-400 font-bold' : orderFlow.cvdTrend === 'FALLING' ? 'text-rose-400 font-bold' : 'text-slate-400'}>
                {orderFlow.cvdTrend}
              </span>
              {' · '}
              <span className="text-slate-300">Net {orderFlow.currentCvd.toFixed(2)}</span>
            </span>
          </div>
          {orderFlow.cvdSeries.length < 2 ? (
            <div className="h-32 rounded-lg border border-slate-800/80 bg-[#080C12] flex items-center justify-center text-[11px] font-mono text-slate-500">
              Awaiting candle delta series...
            </div>
          ) : (
            <canvas ref={cvdRef} className="w-full h-32 rounded-lg border border-slate-800/80 block" />
          )}

          {flags.divergences && (
            <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
              <div className="text-[10px] font-semibold text-slate-300">Delta & Volume Divergences</div>
              {orderFlow.divergences.length === 0 ? (
                <div className="text-[10px] text-slate-500">No active ZigZag delta/volume divergence detected.</div>
              ) : (
                orderFlow.divergences.map((d, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 text-[10px] font-mono bg-[#080C12] border border-slate-800 rounded px-2 py-1.5"
                  >
                    <span className={d.type.includes('BULL') ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {d.label}
                    </span>
                    <span className="text-slate-400 truncate">{d.detail}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Big Trades + Impulse Levels + Imbalance Log */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {flags.bigTrades && (
          <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-white">Big Trades Detection</h3>
              <input
                type="number"
                min={0}
                step={500}
                value={bigTradeMinUsd}
                onChange={(e) => onChangeBigTradeMinUsd(Math.max(0, Number(e.target.value) || 0))}
                placeholder="Auto 4x"
                title="Min trade USD (0 = Auto 4x average)"
                className="w-24 bg-[#080C12] border border-slate-800 rounded px-2 py-0.5 text-[10px] font-mono text-white"
              />
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 border-b border-slate-800/80 pb-1">
              <span>Buy <strong className="text-emerald-400">${Math.round(orderFlow.bigTradeBuyUsd).toLocaleString()}</strong></span>
              <span>Sell <strong className="text-rose-400">${Math.round(orderFlow.bigTradeSellUsd).toLocaleString()}</strong></span>
              <span>Net <strong className={orderFlow.bigTradeNetUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>${Math.round(orderFlow.bigTradeNetUsd).toLocaleString()}</strong></span>
            </div>
            <div className="max-h-44 overflow-y-auto space-y-1 font-mono tabular-nums text-[10px]">
              {orderFlow.bigTrades.length === 0 ? (
                <div className="py-4 text-center text-slate-500">No big trades above threshold in current buffer.</div>
              ) : (
                orderFlow.bigTrades.slice(0, 16).map((t) => (
                  <div key={t.id} className="grid grid-cols-[44px_1fr_64px_40px] gap-1 items-center">
                    <span className={t.side === 'BUY' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {t.side}
                    </span>
                    <span className="text-slate-200">${formatDynamicPrice(t.price)}</span>
                    <span className="text-right text-slate-300">${Math.round(t.quoteQty).toLocaleString()}</span>
                    <span className="text-right text-amber-300">{t.multipleOfAvg}x</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {(flags.impulseLevels || flags.imbalanceDetection) && (
          <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
            <h3 className="text-xs font-semibold text-white">Impulse Levels & Imbalances</h3>
            <div className="max-h-52 overflow-y-auto space-y-1 font-mono tabular-nums text-[10px]">
              {orderFlow.impulseLevels.slice(0, 6).map((imp, i) => (
                <div key={`imp-${i}`} className="flex items-center justify-between bg-[#080C12] border border-slate-800 rounded px-2 py-1">
                  <span className={imp.direction === 'UP' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    IMPULSE {imp.direction}
                  </span>
                  <span className="text-white">${formatDynamicPrice(imp.price)}</span>
                  <span className="text-amber-300">{imp.volMultiple}x ({imp.strengthPct}%)</span>
                </div>
              ))}
              {cluster.imbalanceEvents.slice(0, 6).map((ev, i) => (
                <div key={`imb-${i}`} className="flex items-center justify-between px-2 py-0.5 text-slate-300">
                  <span className={ev.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}>
                    {ev.stacked ? 'STACKED ' : ''}{ev.side} IMB
                  </span>
                  <span>${formatDynamicPrice(ev.price)}</span>
                  <span className="text-slate-400">{ev.ratio}x</span>
                </div>
              ))}
              {orderFlow.impulseLevels.length === 0 && cluster.imbalanceEvents.length === 0 && (
                <div className="py-4 text-center text-slate-500">No impulse or imbalance levels triggered.</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ZigZag & Zoner */}
      {(flags.zigZag || flags.zoner) && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <h3 className="font-semibold text-white">ZigZag & Zoner (Supply / Demand)</h3>
            <label className="flex items-center gap-1.5 text-[10px] text-slate-400">
              <span>Reversal %</span>
              <input
                type="number"
                min={0.2}
                max={5}
                step={0.1}
                value={zigZagReversalPct}
                onChange={(e) => onChangeZigZagPct(Math.max(0.2, Number(e.target.value) || 0.9))}
                className="w-16 bg-[#080C12] border border-slate-800 rounded px-1.5 py-0.5 text-white font-mono"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[10px] font-mono tabular-nums">
            <div className="space-y-1">
              <div className="text-slate-400 font-sans font-semibold">Recent ZigZag Pivots</div>
              {orderFlow.zigZagPivots.slice(-6).reverse().map((p, idx) => (
                <div key={idx} className="flex items-center justify-between bg-[#080C12] rounded px-2 py-1">
                  <span className={p.type === 'HIGH' ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                    {p.type}
                  </span>
                  <span className="text-white">${formatDynamicPrice(p.price)}</span>
                  <span className={p.legDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    Δ {p.legDelta >= 0 ? '+' : ''}{p.legDelta.toFixed(1)}
                  </span>
                </div>
              ))}
            </div>
            <div className="space-y-1">
              <div className="text-slate-400 font-sans font-semibold">Zoner Liquidity Zones</div>
              {orderFlow.zones.slice(0, 6).map((z) => (
                <div key={z.id} className="flex items-center justify-between bg-[#080C12] rounded px-2 py-1">
                  <span className={z.type === 'SUPPLY' ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                    {z.type}
                  </span>
                  <span className="text-slate-200">
                    ${formatDynamicPrice(z.low)}–${formatDynamicPrice(z.high)}
                  </span>
                  <span className="text-slate-400 truncate max-w-[90px]">{z.strength}</span>
                </div>
              ))}
            </div>
          </div>

          {flags.autoZonerFib && autoZonerFib && (
            <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="font-semibold text-slate-300">
                  Auto-Zoner Fib ({autoZonerFib.direction === 'UP_SWING' ? 'Upswing Retrace' : 'Downswing Retrace'})
                </span>
                {autoZonerFib.nearestLevel && (
                  <span className="font-mono text-amber-300">
                    Near {autoZonerFib.nearestLevel.label} ({autoZonerFib.nearestLevel.distancePct >= 0 ? '+' : ''}
                    {autoZonerFib.nearestLevel.distancePct.toFixed(2)}%)
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 font-mono tabular-nums text-[9px]">
                {autoZonerFib.levels.map((lvl) => (
                  <div
                    key={lvl.label}
                    className={`bg-[#080C12] border rounded px-1.5 py-1 flex items-center justify-between ${
                      lvl.isGoldenPocket ? 'border-amber-500/40 text-amber-200' : 'border-slate-800 text-slate-300'
                    }`}
                  >
                    <span className="font-semibold">{lvl.label}</span>
                    <span>${formatDynamicPrice(lvl.price)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* D. Depth of Market (DOM), Order Walls, Heatmap, VoLO */}
      {flags.domLadder && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <h3 className="font-semibold text-white">Depth of Market (DOM) & Order Walls</h3>
            <span className={`text-[10px] font-mono ${isStale ? 'text-amber-300 font-bold' : 'text-slate-400'}`}>
              {isStale ? 'STALE DATA — PAUSED' : `${feedSource} · Spread ${dom.spreadBps.toFixed(2)} bps`}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono tabular-nums border-b border-slate-800 pb-2">
            <div>
              <div className="text-slate-400">Avg Bid / Ask</div>
              <div className="text-white">
                {dom.avgBidQty.toFixed(2)} / {dom.avgAskQty.toFixed(2)}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Book Imbalance</div>
              <div className={dom.imbalancePct >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {dom.imbalancePct >= 0 ? '+' : ''}{dom.imbalancePct.toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-slate-400">Top Bid Wall</div>
              <div className="text-emerald-400">
                {dom.topBidWall ? `$${formatDynamicPrice(dom.topBidWall.price)} (${Math.round(dom.topBidWall.usd / 1000)}k)` : '--'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Top Ask Wall</div>
              <div className="text-rose-400">
                {dom.topAskWall ? `$${formatDynamicPrice(dom.topAskWall.price)} (${Math.round(dom.topAskWall.usd / 1000)}k)` : '--'}
              </div>
            </div>
          </div>

          {dom.bids.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500">
              Awaiting live L2 order book snapshot...
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 font-mono tabular-nums text-[10px]">
              <div className="space-y-0.5">
                <div className="flex justify-between text-[9px] text-emerald-400 font-semibold pb-1">
                  <span>Bid Size</span>
                  <span>Price</span>
                </div>
                {dom.bids.slice(0, 12).map((b) => (
                  <div key={`b-${b.price}`} className="relative flex justify-between px-1.5 py-0.5 rounded overflow-hidden">
                    <div
                      className={`absolute inset-y-0 right-0 ${b.isOrderWall ? 'bg-emerald-500/35' : 'bg-emerald-500/15'}`}
                      style={{ width: `${b.pctOfMax}%` }}
                    />
                    <span className={`relative z-10 ${b.isLargeOrder ? 'text-amber-300 font-bold' : 'text-slate-200'}`}>
                      {b.qty.toFixed(2)}
                    </span>
                    <span className="relative z-10 text-emerald-300">${formatDynamicPrice(b.price)}</span>
                  </div>
                ))}
              </div>
              <div className="space-y-0.5">
                <div className="flex justify-between text-[9px] text-rose-400 font-semibold pb-1">
                  <span>Price</span>
                  <span>Ask Size</span>
                </div>
                {dom.asks.slice(0, 12).map((a) => (
                  <div key={`a-${a.price}`} className="relative flex justify-between px-1.5 py-0.5 rounded overflow-hidden">
                    <div
                      className={`absolute inset-y-0 left-0 ${a.isOrderWall ? 'bg-rose-500/35' : 'bg-rose-500/15'}`}
                      style={{ width: `${a.pctOfMax}%` }}
                    />
                    <span className="relative z-10 text-rose-300">${formatDynamicPrice(a.price)}</span>
                    <span className={`relative z-10 ${a.isLargeOrder ? 'text-amber-300 font-bold' : 'text-slate-200'}`}>
                      {a.qty.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

        </div>
      )}

      {/* Heatmap (rendered independently if enabled) */}
      {flags.heatmap && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-slate-400">
            <span className="font-semibold text-slate-200">Liquidity Heatmap (DOM History)</span>
            <span className="font-mono">{domHistory.length} frames</span>
          </div>
          {domHistory.length === 0 ? (
            <div className="h-[150px] rounded-lg border border-slate-800/80 bg-[#080C12] flex items-center justify-center text-[11px] font-mono text-slate-500">
              Collecting live order book snapshots...
            </div>
          ) : (
            <canvas ref={heatmapRef} className="w-full h-[150px] rounded-lg border border-slate-800/80 block" />
          )}
        </div>
      )}

      {/* VoLO (rendered independently if enabled) */}
      {flags.voloTracker && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-1.5">
          <div className="text-[10px] font-semibold text-slate-200">
            VoLO — Volume of Limit Orders (Added / Pulled / Absorbed)
          </div>
          {dom.voloEvents.length === 0 ? (
            <div className="text-[10px] text-slate-500">Listening for significant L2 limit-order size changes...</div>
          ) : (
            <div className="max-h-36 overflow-y-auto space-y-1 font-mono tabular-nums text-[10px]">
              {dom.voloEvents.map((ev, i) => (
                <div key={`${ev.price}-${i}`} className="grid grid-cols-[44px_1fr_76px_84px] gap-1 bg-[#080C12] rounded px-2 py-1">
                  <span className={ev.side === 'BID' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    {ev.side}
                  </span>
                  <span className="text-slate-200">${formatDynamicPrice(ev.price)}</span>
                  <span className={ev.deltaQty >= 0 ? 'text-emerald-400 text-right' : 'text-rose-400 text-right'}>
                    {ev.deltaQty >= 0 ? '+' : ''}{ev.deltaQty.toFixed(2)}
                  </span>
                  <span className={`text-right ${ev.event === 'ADDED' ? 'text-sky-300' : ev.event === 'ABSORBED_RISK' ? 'text-amber-300' : 'text-rose-300'}`}>
                    {ev.event}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Live Time & Sales (Tick Tape) & Aggressive Sweep Detector */}
      {flags.timeAndSalesTape && timeAndSales && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={() => setTapeExpanded((v) => !v)}
              className="font-semibold text-white cursor-pointer text-left"
            >
              Time & Sales Tape ({tapeExpanded ? 'Hide' : 'Show'})
            </button>
            <div className="flex items-center gap-2">
              {onChangeTapeMinUsd && (
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={tapeMinUsd}
                  onChange={(e) => onChangeTapeMinUsd(Math.max(0, Number(e.target.value) || 0))}
                  placeholder="Min $"
                  title="Minimum fill USD filter"
                  className="w-20 bg-[#080C12] border border-slate-800 rounded px-1.5 py-0.5 text-[10px] font-mono text-white"
                />
              )}
              <span className="text-[10px] font-mono tabular-nums text-slate-400">
                {timeAndSales.tradesPerSec} t/s · ${Math.round(timeAndSales.usdPerSec).toLocaleString()}/s
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums bg-[#080C12] border border-slate-800 rounded-lg px-2 py-1">
            <span>
              Buy Share <strong className={timeAndSales.buyRatioPct >= 50 ? 'text-emerald-400' : 'text-rose-400'}>{timeAndSales.buyRatioPct}%</strong>
            </span>
            {timeAndSales.sweepDetected ? (
              <span className={timeAndSales.sweepDetected.side === 'BUY' ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                {timeAndSales.sweepDetected.side} SWEEP {timeAndSales.sweepDetected.count} fills (${Math.round(timeAndSales.sweepDetected.burstUsd).toLocaleString()})
              </span>
            ) : (
              <span className="text-slate-500">No active multi-level sweep</span>
            )}
          </div>

          {tapeExpanded && (
            <div className="max-h-44 overflow-y-auto space-y-0.5 font-mono tabular-nums text-[10px]">
              {timeAndSales.recentTrades.length === 0 ? (
                <div className="py-4 text-center text-slate-500">Awaiting live aggTrade stream...</div>
              ) : (
                timeAndSales.recentTrades.slice(0, 24).map((t) => (
                  <div key={t.id} className="grid grid-cols-[54px_38px_1fr_68px] gap-1 px-1.5 py-0.5 rounded bg-[#080C12]/80">
                    <span className="text-slate-500">{new Date(t.time).toISOString().slice(11, 19)}</span>
                    <span className={t.side === 'BUY' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {t.side}
                    </span>
                    <span className="text-slate-200">${formatDynamicPrice(t.price)}</span>
                    <span className="text-right text-slate-300">${Math.round(t.quoteQty).toLocaleString()}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
