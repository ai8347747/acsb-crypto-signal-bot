import React, { useState } from 'react';
import {
  ClusterAnalysisResult,
  VolumeProfileResult,
  DeltaRiverFeatureFlags,
  type ClusterSearchAnomaly,
  type SessionProfileSummary
} from '../../engine/deltaRiverEngine';
import { formatDynamicPrice } from '../../context/SignalSyncContext';

type ClusterDisplayMode = 'bid_ask' | 'vol_delta' | 'histogram' | 'gradient';

interface Props {
  cluster: ClusterAnalysisResult;
  profile: VolumeProfileResult;
  livePrice: number;
  flags: DeltaRiverFeatureFlags;
  totalKlines: number;
  rangeBars: number;
  onChangeRangeBars: (n: number) => void;
  minVolumeFilter: number;
  onChangeMinVolumeFilter: (v: number) => void;
  imbalanceRatio: number;
  onChangeImbalanceRatio: (v: number) => void;
  profileMode: 'AUTO' | 'LOCAL';
  onChangeProfileMode: (m: 'AUTO' | 'LOCAL') => void;
  rowsPerBar: number;
  onChangeRowsPerBar: (n: number) => void;
  clusterSearch?: { anomalies: ClusterSearchAnomaly[]; unfinishedHighCount: number; unfinishedLowCount: number };
  sessionProfiles?: { sessions: SessionProfileSummary[]; nakedPocs: Array<{ session: string; price: number; distancePct: number }> };
}

export const DeltaRiverClusterProfilePanel: React.FC<Props> = ({
  cluster,
  profile,
  livePrice,
  flags,
  totalKlines,
  rangeBars,
  onChangeRangeBars,
  minVolumeFilter,
  onChangeMinVolumeFilter,
  imbalanceRatio,
  onChangeImbalanceRatio,
  profileMode,
  onChangeProfileMode,
  rowsPerBar,
  onChangeRowsPerBar,
  clusterSearch,
  sessionProfiles
}) => {
  const [subView, setSubView] = useState<'footprint' | 'vbp' | 'vbt'>('footprint');
  const [displayMode, setDisplayMode] = useState<ClusterDisplayMode>('bid_ask');
  const maxProfileVol = Math.max(...profile.rows.map((r) => r.totalVol), 1e-9);
  const maxTimeVol = Math.max(...cluster.volumeByTime.map((t) => t.volume), 1e-9);
  const maxVbpVol = Math.max(...cluster.volumeByPrice.map((v) => v.totalVol), 1e-9);

  const fmtTime = (ms: number) =>
    new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="space-y-4">
      {/* Controls Bar */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-[#080C12] p-0.5 rounded-lg border border-slate-800">
            {(['footprint', 'vbp', 'vbt'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setSubView(tab)}
                className={`px-2.5 py-1 rounded-md text-[10px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                  subView === tab
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab === 'footprint' ? 'Cluster Chart' : tab === 'vbp' ? 'Volume by Price' : 'Volume by Time'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-[#080C12] p-0.5 rounded-lg border border-slate-800">
            {(['AUTO', 'LOCAL'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeProfileMode(mode)}
                className={`px-2 py-1 rounded-md text-[10px] font-semibold cursor-pointer whitespace-nowrap ${
                  profileMode === mode
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {mode === 'AUTO' ? 'Auto Profile' : 'Local Profile'}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
          <label className="space-y-1 text-slate-400">
            <span>Local Range ({Math.min(rangeBars, totalKlines)} bars)</span>
            <input
              type="range"
              min={6}
              max={Math.max(12, Math.min(60, totalKlines || 40))}
              value={rangeBars}
              onChange={(e) => onChangeRangeBars(Number(e.target.value))}
              className="w-full accent-sky-400"
            />
          </label>
          <label className="space-y-1 text-slate-400">
            <span>Rows / Bar ({rowsPerBar})</span>
            <input
              type="range"
              min={4}
              max={12}
              value={rowsPerBar}
              onChange={(e) => onChangeRowsPerBar(Number(e.target.value))}
              className="w-full accent-sky-400"
            />
          </label>
          <label className="space-y-1 text-slate-400">
            <span>Imbalance Ratio (x)</span>
            <input
              type="number"
              min={1.5}
              max={10}
              step={0.5}
              value={imbalanceRatio}
              onChange={(e) => onChangeImbalanceRatio(Math.max(1.5, Number(e.target.value) || 3))}
              className="w-full bg-[#080C12] border border-slate-800 rounded px-2 py-1 text-white font-mono tabular-nums"
            />
          </label>
          <label className="space-y-1 text-slate-400">
            <span>Min Vol Filter</span>
            <input
              type="number"
              min={0}
              step={0.1}
              value={minVolumeFilter}
              onChange={(e) => onChangeMinVolumeFilter(Math.max(0, Number(e.target.value) || 0))}
              className="w-full bg-[#080C12] border border-slate-800 rounded px-2 py-1 text-white font-mono tabular-nums"
            />
          </label>
        </div>

        {/* Summary Strip (unboxed, tabular-nums) */}
        <div className="pt-2 border-t border-slate-800/80 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono tabular-nums">
          <div>
            <div className="text-slate-400">Total Ask / Bid</div>
            <div className="text-white font-semibold">
              <span className="text-emerald-400">{cluster.totalAskVol.toFixed(1)}</span>
              {' / '}
              <span className="text-rose-400">{cluster.totalBidVol.toFixed(1)}</span>
            </div>
          </div>
          <div>
            <div className="text-slate-400">Range Delta</div>
            <div className={`font-semibold ${cluster.totalDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {cluster.totalDelta >= 0 ? '+' : ''}{cluster.totalDelta.toFixed(2)}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Max Vol / Bar</div>
            <div className="text-amber-300 font-semibold">
              {cluster.maxBarVolume ? `${cluster.maxBarVolume.volume.toFixed(1)} @ ${fmtTime(cluster.maxBarVolume.openTime)}` : '--'}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Max Δ / Candle</div>
            <div className={`font-semibold ${(cluster.maxBarDelta?.delta || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {cluster.maxBarDelta
                ? `${cluster.maxBarDelta.delta >= 0 ? '+' : ''}${cluster.maxBarDelta.delta.toFixed(1)}`
                : '--'}
            </div>
          </div>
        </div>
      </div>

      {/* A. Cluster Chart / VbP / VbT */}
      {flags.clusterAnalysis && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <h3 className="font-semibold text-white">
              {subView === 'footprint'
                ? 'Cluster Footprint'
                : subView === 'vbp'
                ? 'Volume by Price'
                : 'Volume by Time'}
            </h3>
            {subView === 'footprint' ? (
              <div className="flex items-center gap-1 bg-[#080C12] p-0.5 rounded-lg border border-slate-800">
                {(
                  [
                    { id: 'bid_ask', label: 'Bid × Ask' },
                    { id: 'vol_delta', label: 'Vol + Δ' },
                    { id: 'histogram', label: 'Histogram' },
                    { id: 'gradient', label: 'Gradient' }
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setDisplayMode(m.id)}
                    className={`px-1.5 py-0.5 rounded text-[9px] font-semibold cursor-pointer whitespace-nowrap ${
                      displayMode === m.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-[10px] text-slate-400 font-mono">
                Imbalances: {cluster.imbalanceEvents.length}
              </span>
            )}
          </div>

          {cluster.candles.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              Awaiting candle and trade data for cluster aggregation...
            </div>
          ) : subView === 'footprint' ? (
            <div className="overflow-x-auto pb-2">
              <div className="flex gap-2 min-w-max">
                {cluster.candles.slice(-10).map((bar) => {
                  const bullish = bar.close >= bar.open;
                  return (
                    <div
                      key={bar.openTime}
                      className="w-[122px] shrink-0 bg-[#080C12] border border-slate-800 rounded-lg p-1.5 space-y-1 font-mono tabular-nums"
                    >
                      <div className="flex items-center justify-between text-[9px] text-slate-400 border-b border-slate-800/80 pb-1">
                        <span>{fmtTime(bar.openTime)}</span>
                        <span className={bullish ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                          {bar.hasRealTrades ? 'LIVE' : 'TAKER'}
                        </span>
                      </div>

                      <div className="space-y-0.5">
                        {bar.rows.map((r, idx) => {
                          const intensity = bar.maxLevelVol > 0 ? Math.min(1, r.totalVol / bar.maxLevelVol) : 0;
                          const rowBg = r.isPoc
                            ? 'bg-amber-500/20 border border-amber-400/60'
                            : r.imbalanceBuy
                            ? 'bg-emerald-500/20'
                            : r.imbalanceSell
                            ? 'bg-rose-500/20'
                            : displayMode === 'gradient'
                            ? r.delta >= 0
                              ? 'bg-emerald-500/15'
                              : 'bg-rose-500/15'
                            : '';

                          if (displayMode === 'histogram') {
                            return (
                              <div
                                key={idx}
                                className={`relative text-[9px] px-1 py-0.5 rounded overflow-hidden ${rowBg} ${
                                  r.passesFilter ? 'opacity-100' : 'opacity-30'
                                }`}
                                title={`Price $${formatDynamicPrice(r.priceMid)} | Vol ${r.totalVol.toFixed(1)} | Δ ${r.delta.toFixed(1)}`}
                              >
                                <div
                                  className={`absolute inset-y-0 left-0 ${r.delta >= 0 ? 'bg-emerald-500/35' : 'bg-rose-500/35'}`}
                                  style={{ width: `${Math.round(intensity * 100)}%` }}
                                />
                                <div className="relative z-10 flex items-center justify-between">
                                  <span className="text-slate-200">{r.totalVol.toFixed(1)}</span>
                                  <span className={r.delta >= 0 ? 'text-emerald-300 font-semibold' : 'text-rose-300 font-semibold'}>
                                    {r.delta >= 0 ? '+' : ''}{r.delta.toFixed(1)}
                                  </span>
                                </div>
                              </div>
                            );
                          }

                          if (displayMode === 'vol_delta') {
                            return (
                              <div
                                key={idx}
                                className={`flex items-center justify-between text-[9px] px-1 py-0.5 rounded ${rowBg} ${
                                  r.passesFilter ? 'opacity-100' : 'opacity-30'
                                }`}
                                title={`Price $${formatDynamicPrice(r.priceMid)} | Bid ${r.bidVol.toFixed(2)} | Ask ${r.askVol.toFixed(2)}`}
                              >
                                <span className="text-slate-200">{r.totalVol.toFixed(1)}</span>
                                <span className={r.delta >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                                  {r.delta >= 0 ? '+' : ''}{r.delta.toFixed(1)}
                                </span>
                              </div>
                            );
                          }

                          return (
                            <div
                              key={idx}
                              className={`grid grid-cols-3 text-[9px] px-1 py-0.5 rounded ${rowBg} ${
                                r.passesFilter ? 'opacity-100' : 'opacity-30'
                              }`}
                              style={
                                displayMode === 'gradient' && !r.isPoc
                                  ? {
                                      backgroundColor:
                                        r.delta >= 0
                                          ? `rgba(16, 185, 129, ${(0.08 + intensity * 0.42).toFixed(2)})`
                                          : `rgba(244, 63, 94, ${(0.08 + intensity * 0.42).toFixed(2)})`
                                    }
                                  : undefined
                              }
                              title={`Price $${formatDynamicPrice(r.priceMid)} | Bid ${r.bidVol.toFixed(2)} | Ask ${r.askVol.toFixed(2)} | Delta ${r.delta.toFixed(2)}`}
                            >
                              <span className={r.imbalanceSell ? 'text-rose-300 font-bold' : 'text-rose-400/90'}>
                                {r.bidVol.toFixed(1)}
                              </span>
                              <span
                                className={`text-center font-semibold ${
                                  r.isMaxDelta
                                    ? 'text-amber-300'
                                    : r.delta >= 0
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                                }`}
                                style={{ opacity: 0.45 + intensity * 0.55 }}
                              >
                                {r.delta >= 0 ? '+' : ''}{r.delta.toFixed(1)}
                              </span>
                              <span
                                className={`text-right ${
                                  r.imbalanceBuy ? 'text-emerald-300 font-bold' : 'text-emerald-400/90'
                                }`}
                              >
                                {r.askVol.toFixed(1)}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="pt-1 border-t border-slate-800/80 flex items-center justify-between text-[9px]">
                        <span className="text-slate-400">V {bar.totalVol.toFixed(0)}</span>
                        <span className={bar.delta >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          Δ {bar.delta >= 0 ? '+' : ''}{bar.delta.toFixed(1)}
                        </span>
                      </div>
                      {(bar.stackedBuyImbalance || bar.stackedSellImbalance) && (
                        <div
                          className={`text-[8px] font-bold text-center ${
                            bar.stackedBuyImbalance ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {bar.stackedBuyImbalance ? 'STACKED BUY IMB' : 'STACKED SELL IMB'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : subView === 'vbp' ? (
            <div className="space-y-1 max-h-72 overflow-y-auto pr-1 font-mono tabular-nums text-[10px]">
              {cluster.volumeByPrice.slice(0, 28).map((row) => {
                const widthPct = (row.totalVol / maxVbpVol) * 100;
                const bidShare = row.totalVol > 0 ? (row.bidVol / row.totalVol) * 100 : 50;
                return (
                  <div key={row.price} className="grid grid-cols-[74px_1fr_56px] items-center gap-2">
                    <span className="text-slate-300">${formatDynamicPrice(row.price)}</span>
                    <div className="h-3.5 bg-[#080C12] rounded overflow-hidden flex">
                      <div
                        className="bg-rose-500/70 h-full"
                        style={{ width: `${(widthPct * bidShare) / 100}%` }}
                      />
                      <div
                        className="bg-emerald-500/70 h-full"
                        style={{ width: `${(widthPct * (100 - bidShare)) / 100}%` }}
                      />
                    </div>
                    <span className={`text-right ${row.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {row.delta >= 0 ? '+' : ''}{row.delta.toFixed(1)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-1 max-h-72 overflow-y-auto pr-1 font-mono tabular-nums text-[10px]">
              {cluster.volumeByTime.slice(-24).reverse().map((row) => (
                <div key={row.openTime} className="grid grid-cols-[56px_1fr_64px] items-center gap-2">
                  <span className="text-slate-400">{fmtTime(row.openTime)}</span>
                  <div className="h-3.5 bg-[#080C12] rounded overflow-hidden">
                    <div
                      className={row.delta >= 0 ? 'bg-emerald-500/70 h-full' : 'bg-rose-500/70 h-full'}
                      style={{ width: `${(row.volume / maxTimeVol) * 100}%` }}
                    />
                  </div>
                  <span className="text-right text-slate-200">{row.volume.toFixed(1)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* B. Volume Profile (Auto / Local, POC, Value Area, HVN, LVN) */}
      {flags.volumeProfile && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <h3 className="font-semibold text-white">
              Volume Profile ({profile.mode === 'LOCAL' ? 'Local Range' : 'Auto Session'})
            </h3>
            <div className="text-[10px] font-mono tabular-nums text-slate-400">
              <span>POC <strong className="text-amber-300">${formatDynamicPrice(profile.pocPrice)}</strong></span>
              {' · '}
              <span>VAH <strong className="text-emerald-300">${formatDynamicPrice(profile.vahPrice)}</strong></span>
              {' · '}
              <span>VAL <strong className="text-rose-300">${formatDynamicPrice(profile.valPrice)}</strong></span>
              {' · '}
              <span>VA {profile.valueAreaVolumePct}%</span>
            </div>
          </div>

          <div className="space-y-1 max-h-64 overflow-y-auto pr-1 font-mono tabular-nums text-[10px]">
            {profile.rows.map((r, i) => {
              const isNearLive = livePrice > 0 && livePrice >= r.priceLow && livePrice <= r.priceHigh;
              const widthPct = (r.totalVol / maxProfileVol) * 100;
              return (
                <div
                  key={i}
                  className={`grid grid-cols-[74px_1fr_42px_54px] items-center gap-2 px-1 rounded ${
                    isNearLive ? 'bg-sky-500/10' : ''
                  }`}
                >
                  <span className={r.isPoc ? 'text-amber-300 font-bold' : r.inValueArea ? 'text-white' : 'text-slate-500'}>
                    ${formatDynamicPrice(r.priceMid)}
                  </span>
                  <div className="h-3 bg-[#080C12] rounded overflow-hidden flex items-center">
                    <div
                      className={`h-full ${
                        r.isPoc
                          ? 'bg-amber-400'
                          : r.inValueArea
                          ? 'bg-sky-500/70'
                          : 'bg-slate-600/60'
                      }`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  <span className="text-[9px] text-center font-semibold">
                    {r.isPoc ? (
                      <span className="text-amber-300">POC</span>
                    ) : flags.hvnLvn && r.nodeType === 'HVN' ? (
                      <span className="text-emerald-400">HVN</span>
                    ) : flags.hvnLvn && r.nodeType === 'LVN' ? (
                      <span className="text-rose-400">LVN</span>
                    ) : (
                      <span className="text-slate-600">·</span>
                    )}
                  </span>
                  <span className="text-right text-slate-300">{r.totalVol.toFixed(1)}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Cluster Search Anomaly Scanner & Unfinished Auctions */}
      {flags.clusterSearch && clusterSearch && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <h3 className="font-semibold text-white">Cluster Search & Unfinished Auctions</h3>
            <span className="text-[10px] font-mono tabular-nums text-slate-400">
              UF High {clusterSearch.unfinishedHighCount} · UF Low {clusterSearch.unfinishedLowCount}
            </span>
          </div>
          {clusterSearch.anomalies.length === 0 ? (
            <div className="text-[10px] text-slate-500">
              No anomalous volume clusters or unfinished auctions above 2.4x mean in range.
            </div>
          ) : (
            <div className="max-h-44 overflow-y-auto space-y-1 font-mono tabular-nums text-[10px]">
              {clusterSearch.anomalies.slice(0, 12).map((a) => (
                <div
                  key={a.id}
                  className="bg-[#080C12] border border-slate-800 rounded px-2 py-1 grid grid-cols-[1fr_74px_56px_44px] items-center gap-1"
                >
                  <span className={a.bias === 'BULLISH' ? 'text-emerald-400 font-semibold truncate' : a.bias === 'BEARISH' ? 'text-rose-400 font-semibold truncate' : 'text-slate-300 truncate'}>
                    {a.kind.replace('_', ' ')}
                  </span>
                  <span className="text-white">${formatDynamicPrice(a.price)}</span>
                  <span className={a.delta >= 0 ? 'text-emerald-300 text-right' : 'text-rose-300 text-right'}>
                    {a.delta >= 0 ? '+' : ''}{a.delta.toFixed(1)}
                  </span>
                  <span className="text-amber-300 text-right">{a.volMultiple}x</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Session Volume Profiles (Tokyo / London / NY) + Naked POC (nPOC) */}
      {flags.sessionProfilesNpoc && sessionProfiles && (
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <h3 className="font-semibold text-white">Session Profiles & Naked POC (nPOC)</h3>
            <span className="text-[10px] font-mono text-amber-300">
              {sessionProfiles.nakedPocs.length} Untested nPOC
            </span>
          </div>

          {sessionProfiles.sessions.length === 0 ? (
            <div className="text-[10px] text-slate-500">Collecting multi-session candle history...</div>
          ) : (
            <div className="space-y-1.5 font-mono tabular-nums text-[10px]">
              {sessionProfiles.sessions.map((s) => (
                <div
                  key={s.session}
                  className="bg-[#080C12] border border-slate-800 rounded-lg px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-sans font-semibold text-slate-200">{s.session}</span>
                    <span className={s.isNakedPoc ? 'text-amber-300 font-bold' : 'text-slate-400'}>
                      {s.isNakedPoc ? 'NAKED POC' : `${s.bars} bars`}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 text-[9px] text-slate-400">
                    <span>POC <strong className="text-amber-300">${formatDynamicPrice(s.pocPrice)}</strong></span>
                    <span>VAH <strong className="text-emerald-300">${formatDynamicPrice(s.vahPrice)}</strong></span>
                    <span>VAL <strong className="text-rose-300">${formatDynamicPrice(s.valPrice)}</strong></span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
