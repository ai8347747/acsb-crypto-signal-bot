import React, { useState, useMemo, useEffect } from 'react';
import {
  Shield,
  ArrowUpRight,
  ArrowDownRight,
  Bell,
  Camera,
  Send,
  Trash2,
  Plus,
  Download,
  Lock
} from 'lucide-react';
import {
  type DeltaRiverKline,
  type ClusterAnalysisResult,
  type VolumeProfileResult,
  type OrderFlowAnalysisResult,
  type DomAnalysisResult,
  type ShadowOrderPosition,
  type DeltaRiverAlertRule,
  type DeltaRiverAlertType,
  type DeltaRiverTriggeredAlert,
  calculateRiskBasedPositionSize,
  playDeltaRiverAlertChime
} from '../../engine/deltaRiverEngine';

interface DeltaRiverShadowTradingAlertsPanelProps {
  mode: 'trading' | 'alerts';
  symbol: string;
  timeframe: string;
  livePrice: number;
  klines: DeltaRiverKline[];
  cluster: ClusterAnalysisResult;
  volumeProfile: VolumeProfileResult;
  orderFlow: OrderFlowAnalysisResult;
  dom: DomAnalysisResult;
  prefillSide?: 'LONG' | 'SHORT';
  shadowPositions: ShadowOrderPosition[];
  onChangeShadowPositions: (next: ShadowOrderPosition[]) => void;
  alertRules: DeltaRiverAlertRule[];
  onChangeAlertRules: (next: DeltaRiverAlertRule[]) => void;
  triggeredAlerts: DeltaRiverTriggeredAlert[];
  onClearTriggeredAlerts: () => void;
  audioEnabled?: boolean;
  onToggleAudio?: () => void;
}

const ALERT_TYPE_LABELS: Record<DeltaRiverAlertType, string> = {
  PRICE_LEVEL: 'Price Level',
  CUSTOM_VOLUME: 'Custom Volume',
  CUMULATIVE_DELTA: 'Cumulative Delta',
  IMBALANCE: 'Imbalance Ratio',
  IMPULSE_LEVEL: 'Impulse Strength %',
  BIG_TRADE: 'Big Trade USD'
};

function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '--';
  if (p >= 1000) return p.toFixed(2);
  if (p >= 10) return p.toFixed(3);
  if (p >= 1) return p.toFixed(4);
  return p.toFixed(6);
}

export const DeltaRiverShadowTradingAlertsPanel: React.FC<DeltaRiverShadowTradingAlertsPanelProps> = ({
  mode,
  symbol,
  timeframe,
  livePrice,
  klines,
  cluster,
  volumeProfile,
  orderFlow,
  dom,
  prefillSide = 'LONG',
  shadowPositions,
  onChangeShadowPositions,
  alertRules,
  onChangeAlertRules,
  triggeredAlerts,
  onClearTriggeredAlerts,
  audioEnabled = false,
  onToggleAudio
}) => {
  // Shadow Order Ticket state
  const [side, setSide] = useState<'LONG' | 'SHORT'>(prefillSide);
  useEffect(() => {
    setSide(prefillSide);
  }, [prefillSide]);
  const [accountUsd, setAccountUsd] = useState(1000);
  const [riskPct, setRiskPct] = useState(1.0);
  const [leverage, setLeverage] = useState(5);
  const [slPctInput, setSlPctInput] = useState(1.0);
  const [tpPctInput, setTpPctInput] = useState(2.0);
  const [trailingEnabled, setTrailingEnabled] = useState(true);
  const [trailingPct, setTrailingPct] = useState(0.6);
  const [safeTpEnabled, setSafeTpEnabled] = useState(true);
  const [orderNotice, setOrderNotice] = useState<string | null>(null);

  // Alert Form state
  const [alertType, setAlertType] = useState<DeltaRiverAlertType>('PRICE_LEVEL');
  const [alertDirection, setAlertDirection] = useState<'ABOVE' | 'BELOW' | 'ANY'>('ABOVE');
  const [alertThreshold, setAlertThreshold] = useState<string>('');
  const [alertSendTg, setAlertSendTg] = useState(false);
  const [tgStatus, setTgStatus] = useState<string | null>(null);
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null);
  const [sendingPhoto, setSendingPhoto] = useState(false);

  const effectiveEntry =
    side === 'LONG' ? dom.bestAsk || livePrice : dom.bestBid || livePrice;

  const stopLossPrice =
    effectiveEntry > 0
      ? side === 'LONG'
        ? effectiveEntry * (1 - slPctInput / 100)
        : effectiveEntry * (1 + slPctInput / 100)
      : 0;

  const takeProfitPrice =
    effectiveEntry > 0
      ? side === 'LONG'
        ? effectiveEntry * (1 + tpPctInput / 100)
        : effectiveEntry * (1 - tpPctInput / 100)
      : 0;

  const sizing = useMemo(
    () =>
      calculateRiskBasedPositionSize({
        accountUsd,
        riskPct,
        entryPrice: effectiveEntry,
        stopLossPrice,
        leverage
      }),
    [accountUsd, riskPct, effectiveEntry, stopLossPrice, leverage]
  );

  const openPositions = shadowPositions.filter((p) => p.status === 'OPEN');
  const closedPositions = shadowPositions.filter((p) => p.status === 'CLOSED').slice(0, 15);

  const handleOpenShadowOrder = () => {
    if (effectiveEntry <= 0 || sizing.sizeUnits <= 0) {
      setOrderNotice('Waiting for valid live price before placing shadow order.');
      return;
    }
    const pos: ShadowOrderPosition = {
      id: `shd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      symbol,
      side,
      entryPrice: effectiveEntry,
      sizeUnits: sizing.sizeUnits,
      initialSizeUnits: sizing.sizeUnits,
      notionalUsd: sizing.notionalUsd,
      marginUsd: sizing.marginUsd,
      leverage,
      stopLoss: stopLossPrice,
      takeProfit: takeProfitPrice,
      breakEvenActive: false,
      trailingStopEnabled: trailingEnabled,
      trailingStopPct: trailingPct,
      safeTpEnabled,
      safeTpTriggered: false,
      highestPrice: effectiveEntry,
      lowestPrice: effectiveEntry,
      realizedPnlUsd: 0,
      unrealizedPnlUsd: 0,
      status: 'OPEN',
      openedAt: Date.now(),
      shadowMode: true
    };
    onChangeShadowPositions([pos, ...shadowPositions]);
    setOrderNotice(`Shadow ${side} ${symbol} opened @ $${fmtPrice(effectiveEntry)} (No live exchange order sent).`);
  };

  const handleBreakEven = (id: string) => {
    onChangeShadowPositions(
      shadowPositions.map((p) =>
        p.id === id ? { ...p, stopLoss: p.entryPrice, breakEvenActive: true } : p
      )
    );
  };

  const handleToggleTrailing = (id: string) => {
    onChangeShadowPositions(
      shadowPositions.map((p) =>
        p.id === id ? { ...p, trailingStopEnabled: !p.trailingStopEnabled } : p
      )
    );
  };

  const handlePartialClose = (pos: ShadowOrderPosition, pct: number) => {
    const px = pos.symbol === symbol && livePrice > 0 ? livePrice : pos.entryPrice;
    const isLong = pos.side === 'LONG';
    const closeUnits = pct >= 100 ? pos.sizeUnits : pos.sizeUnits * (pct / 100);
    const pnl = isLong ? (px - pos.entryPrice) * closeUnits : (pos.entryPrice - px) * closeUnits;
    const remaining = Math.max(0, pos.sizeUnits - closeUnits);
    const fullyClosed = remaining <= 1e-10 || pct >= 100;

    onChangeShadowPositions(
      shadowPositions.map((p) =>
        p.id === pos.id
          ? {
              ...p,
              sizeUnits: fullyClosed ? 0 : remaining,
              realizedPnlUsd: Number((p.realizedPnlUsd + pnl).toFixed(2)),
              unrealizedPnlUsd: fullyClosed ? 0 : p.unrealizedPnlUsd,
              status: fullyClosed ? 'CLOSED' : 'OPEN',
              closedAt: fullyClosed ? Date.now() : undefined,
              closeReason: fullyClosed ? 'SHADOW_MANUAL_CLOSE' : p.closeReason
            }
          : p
      )
    );
  };

  const handleAddAlertRule = () => {
    const val = parseFloat(alertThreshold);
    if (!Number.isFinite(val)) {
      setTgStatus('Enter a valid numeric threshold.');
      return;
    }
    const rule: DeltaRiverAlertRule = {
      id: `dr-rule-${Date.now()}`,
      symbol,
      type: alertType,
      threshold: val,
      direction: alertDirection,
      enabled: true,
      sendTelegram: alertSendTg,
      label: `${ALERT_TYPE_LABELS[alertType]} ${alertDirection} ${val}`
    };
    onChangeAlertRules([rule, ...alertRules]);
    setAlertThreshold('');
    setTgStatus(`Added alert: ${symbol} ${rule.label}`);
  };

  const handleSendTestTelegram = async (message: string) => {
    setTgStatus('Sending Telegram alert...');
    try {
      const resp = await fetch('/api/telegram/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `<b>DeltaRiver Order Flow Alert</b>\n${message}\n<i>LIVE SIGNAL MODE · Exchange Auto: OFF</i>`,
          parse_mode: 'HTML',
          disable_notification: true
        })
      });
      const json = await resp.json().catch(() => ({}));
      setTgStatus(
        resp.ok && json?.ok !== false
          ? 'Telegram alert dispatched (silent).'
          : json?.error || json?.description || 'Telegram not configured on server.'
      );
    } catch {
      setTgStatus('Network error calling /api/telegram/send');
    }
  };

  const generateScreenshot = (): string | null => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 760;
      canvas.height = 420;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = '#080C12';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Header bar
      ctx.fillStyle = '#0F1622';
      ctx.fillRect(0, 0, canvas.width, 52);
      ctx.fillStyle = '#E2E8F0';
      ctx.font = 'bold 18px monospace';
      ctx.fillText(`DeltaRiver · ${symbol} (${timeframe})`, 20, 32);
      ctx.fillStyle = '#34D399';
      ctx.font = 'bold 13px monospace';
      ctx.fillText(`$${fmtPrice(livePrice)} · LIVE SIGNALS`, 460, 32);

      // Candles area
      const bars = klines.slice(-60);
      if (bars.length > 0) {
        const x0 = 24;
        const y0 = 72;
        const pw = 560;
        const ph = 240;
        const pHigh = Math.max(...bars.map((b) => b.high));
        const pLow = Math.min(...bars.map((b) => b.low));
        const span = Math.max(pHigh - pLow, 1e-9);
        const yOf = (p: number) => y0 + ((pHigh - p) / span) * ph;

        // Grid
        ctx.strokeStyle = '#1E293B';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const gy = y0 + (i / 4) * ph;
          ctx.beginPath();
          ctx.moveTo(x0, gy);
          ctx.lineTo(x0 + pw, gy);
          ctx.stroke();
        }

        // POC / VAH / VAL lines
        const drawLevel = (p: number, color: string, label: string) => {
          if (p <= 0 || p < pLow || p > pHigh) return;
          const y = yOf(p);
          ctx.strokeStyle = color;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x0 + pw, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = color;
          ctx.font = '11px monospace';
          ctx.fillText(`${label} ${fmtPrice(p)}`, x0 + pw + 8, y + 4);
        };
        drawLevel(volumeProfile.vahPrice, '#38BDF8', 'VAH');
        drawLevel(volumeProfile.pocPrice, '#F59E0B', 'POC');
        drawLevel(volumeProfile.valPrice, '#38BDF8', 'VAL');

        // Candlesticks
        const bw = Math.max(3, (pw / bars.length) * 0.65);
        bars.forEach((b, i) => {
          const cx = x0 + ((i + 0.5) / bars.length) * pw;
          const col = b.close >= b.open ? '#10B981' : '#F43F5E';
          ctx.strokeStyle = col;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(cx, yOf(b.high));
          ctx.lineTo(cx, yOf(b.low));
          ctx.stroke();
          const top = Math.min(yOf(b.open), yOf(b.close));
          const h = Math.max(2, Math.abs(yOf(b.close) - yOf(b.open)));
          ctx.fillRect(cx - bw / 2, top, bw, h);
        });
      }

      // Footer telemetry
      ctx.fillStyle = '#0F1622';
      ctx.fillRect(0, 336, canvas.width, 84);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '12px monospace';
      ctx.fillText(`CVD: ${orderFlow.currentCvd.toFixed(2)} (${orderFlow.cvdTrend})`, 24, 366);
      ctx.fillText(`DOM Imbalance: ${dom.imbalancePct.toFixed(1)}%  |  Spread: ${dom.spreadBps.toFixed(2)} bps`, 24, 392);
      ctx.fillText(`Cluster Delta: ${cluster.totalDelta.toFixed(2)}`, 430, 366);
      ctx.fillStyle = '#64748B';
      ctx.fillText(`Generated ${new Date().toUTCString()}`, 430, 392);

      const url = canvas.toDataURL('image/png');
      setScreenshotDataUrl(url);
      setTgStatus('Chart screenshot generated.');
      return url;
    } catch {
      setTgStatus('Failed to render screenshot canvas.');
      return null;
    }
  };

  const handleDownloadScreenshot = () => {
    const url = screenshotDataUrl || generateScreenshot();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `deltariver-${symbol}-${timeframe}-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleSendScreenshotTelegram = async () => {
    const url = screenshotDataUrl || generateScreenshot();
    if (!url) return;
    setSendingPhoto(true);
    setTgStatus('Uploading screenshot to Telegram...');
    try {
      const resp = await fetch('/api/deltariver/telegram-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: url,
          caption: `DeltaRiver ${symbol} (${timeframe}) | $${fmtPrice(livePrice)} | CVD ${orderFlow.cvdTrend} | DOM ${dom.imbalancePct.toFixed(1)}%`
        })
      });
      const json = await resp.json().catch(() => ({}));
      setTgStatus(resp.ok && json?.ok ? 'Screenshot sent to Telegram (silent).' : json?.error || 'Telegram relay not configured.');
    } catch {
      setTgStatus('Error calling /api/deltariver/telegram-photo');
    } finally {
      setSendingPhoto(false);
    }
  };

  if (mode === 'trading') {
    return (
      <div className="space-y-3">
        {/* Local Ticket Guard Banner */}
        <div className="bg-amber-950/20 border border-amber-500/40 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[10px] font-mono">
          <div className="flex items-center gap-1.5 text-amber-300 font-bold">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>PAPER TICKET SIMULATOR</span>
          </div>
          <span className="text-slate-300">Exchange Auto: OFF</span>
        </div>

        {/* Order Ticket */}
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setSide('LONG')}
              className={`py-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-1 cursor-pointer ${
                side === 'LONG'
                  ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300'
                  : 'bg-[#080C12] border-slate-800 text-slate-400'
              }`}
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
              Buy / LONG
            </button>
            <button
              type="button"
              onClick={() => setSide('SHORT')}
              className={`py-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-1 cursor-pointer ${
                side === 'SHORT'
                  ? 'bg-rose-500/20 border-rose-500/60 text-rose-300'
                  : 'bg-[#080C12] border-slate-800 text-slate-400'
              }`}
            >
              <ArrowDownRight className="w-3.5 h-3.5" />
              Sell / SHORT
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-[10px]">
            <label className="space-y-1">
              <span className="text-slate-400">Account ($)</span>
              <input
                type="number"
                value={accountUsd}
                onChange={(e) => setAccountUsd(Math.max(10, Number(e.target.value) || 0))}
                className="w-full bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-white font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Risk (%)</span>
              <input
                type="number"
                step="0.1"
                value={riskPct}
                onChange={(e) => setRiskPct(Math.max(0.1, Math.min(20, Number(e.target.value) || 0.5)))}
                className="w-full bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-white font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Leverage (x)</span>
              <input
                type="number"
                min={1}
                max={25}
                value={leverage}
                onChange={(e) => setLeverage(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
                className="w-full bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-white font-mono tabular-nums"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <label className="space-y-1">
              <span className="text-slate-400">Stop Loss (%)</span>
              <input
                type="number"
                step="0.1"
                value={slPctInput}
                onChange={(e) => setSlPctInput(Math.max(0.1, Number(e.target.value) || 0.5))}
                className="w-full bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-rose-300 font-mono tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Take Profit (%)</span>
              <input
                type="number"
                step="0.1"
                value={tpPctInput}
                onChange={(e) => setTpPctInput(Math.max(0.1, Number(e.target.value) || 1))}
                className="w-full bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1 text-emerald-300 font-mono tabular-nums"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-300">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={trailingEnabled}
                onChange={(e) => setTrailingEnabled(e.target.checked)}
                className="accent-sky-400"
              />
              Trailing ({trailingPct}%)
            </label>
            {trailingEnabled && (
              <input
                type="number"
                step="0.1"
                value={trailingPct}
                onChange={(e) => setTrailingPct(Math.max(0.1, Number(e.target.value) || 0.5))}
                className="w-14 bg-[#080C12] border border-slate-700 rounded px-1.5 py-0.5 font-mono text-white"
              />
            )}
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={safeTpEnabled}
                onChange={(e) => setSafeTpEnabled(e.target.checked)}
                className="accent-emerald-400"
              />
              Safe TP (50% + BE)
            </label>
          </div>

          {/* Risk Sizing Summary */}
          <div className="bg-[#080C12] border border-slate-800 rounded-lg p-2 grid grid-cols-3 gap-2 text-[10px] font-mono tabular-nums">
            <div>
              <div className="text-slate-500">Risk USD</div>
              <div className="text-white font-bold">${sizing.riskUsd.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-slate-500">Notional</div>
              <div className="text-white font-bold">${sizing.notionalUsd.toFixed(0)}</div>
            </div>
            <div>
              <div className="text-slate-500">Margin</div>
              <div className="text-sky-300 font-bold">${sizing.marginUsd.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-slate-500">Market Est</div>
              <div className="text-white">${fmtPrice(effectiveEntry)}</div>
            </div>
            <div>
              <div className="text-slate-500">SL Price</div>
              <div className="text-rose-400">${fmtPrice(stopLossPrice)}</div>
            </div>
            <div>
              <div className="text-slate-500">TP Price</div>
              <div className="text-emerald-400">${fmtPrice(takeProfitPrice)}</div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenShadowOrder}
            className={`w-full py-2.5 rounded-xl font-bold text-xs cursor-pointer transition-colors ${
              side === 'LONG'
                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                : 'bg-rose-500 hover:bg-rose-400 text-white'
            }`}
          >
            Simulate Market {side} ({symbol})
          </button>

          {orderNotice && (
            <div className="text-[10px] font-mono text-sky-300">{orderNotice}</div>
          )}
        </div>

        {/* Open Shadow Orders */}
        <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-white uppercase tracking-wider">
            <span className="flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-sky-400" />
              Open Shadow Orders ({openPositions.length})
            </span>
          </div>
          {openPositions.length === 0 ? (
            <div className="text-[11px] text-slate-500 font-mono py-3 text-center">
              No active shadow positions.
            </div>
          ) : (
            <div className="space-y-2">
              {openPositions.map((pos) => (
                <div key={pos.id} className="bg-[#080C12] border border-slate-800 rounded-lg p-2.5 space-y-2 text-[10px] font-mono tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className={`font-bold ${pos.side === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {pos.symbol} {pos.side} {pos.leverage}x
                    </span>
                    <span className={pos.unrealizedPnlUsd >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {pos.unrealizedPnlUsd >= 0 ? '+' : ''}${pos.unrealizedPnlUsd.toFixed(2)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 text-slate-400">
                    <div>EP: <span className="text-white">{fmtPrice(pos.entryPrice)}</span></div>
                    <div>SL: <span className="text-rose-300">{fmtPrice(pos.stopLoss)}</span></div>
                    <div>TP: <span className="text-emerald-300">{fmtPrice(pos.takeProfit)}</span></div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleBreakEven(pos.id)}
                      className="px-2 py-0.5 rounded border border-sky-500/40 bg-sky-500/15 text-sky-300 cursor-pointer"
                    >
                      {pos.breakEvenActive ? 'BE Set' : 'Break-even'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleTrailing(pos.id)}
                      className={`px-2 py-0.5 rounded border cursor-pointer ${
                        pos.trailingStopEnabled
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                          : 'border-slate-700 text-slate-400'
                      }`}
                    >
                      Trail {pos.trailingStopEnabled ? 'ON' : 'OFF'}
                    </button>
                    {[25, 50, 75, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => handlePartialClose(pos, pct)}
                        className="px-1.5 py-0.5 rounded border border-slate-700 hover:border-rose-400/50 text-slate-300 hover:text-rose-300 cursor-pointer"
                      >
                        {pct === 100 ? 'Close' : `${pct}%`}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Closed Shadow History */}
        {closedPositions.length > 0 && (
          <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-1.5">
            <div className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
              Closed Shadow History ({closedPositions.length})
            </div>
            {closedPositions.map((pos) => (
              <div key={pos.id} className="bg-[#080C12] border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between text-[10px] font-mono tabular-nums">
                <span className="text-slate-300">
                  {pos.symbol} {pos.side} · {pos.closeReason || 'CLOSED'}
                </span>
                <span className={pos.realizedPnlUsd >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {pos.realizedPnlUsd >= 0 ? '+' : ''}${pos.realizedPnlUsd.toFixed(2)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Alerts & Screenshot Export mode (Category G)
  return (
    <div className="space-y-3">
      {/* Create Alert Rule */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold text-white uppercase tracking-wider">
          <Bell className="w-3.5 h-3.5 text-amber-400" />
          DeltaRiver Alert Rules ({symbol})
        </div>

        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <select
            value={alertType}
            onChange={(e) => setAlertType(e.target.value as DeltaRiverAlertType)}
            className="bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono"
          >
            {(Object.keys(ALERT_TYPE_LABELS) as DeltaRiverAlertType[]).map((k) => (
              <option key={k} value={k}>{ALERT_TYPE_LABELS[k]}</option>
            ))}
          </select>
          <select
            value={alertDirection}
            onChange={(e) => setAlertDirection(e.target.value as 'ABOVE' | 'BELOW' | 'ANY')}
            className="bg-[#080C12] border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono"
          >
            <option value="ABOVE">ABOVE / ≥</option>
            <option value="BELOW">BELOW / ≤</option>
            <option value="ANY">ANY</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="number"
            step="any"
            value={alertThreshold}
            onChange={(e) => setAlertThreshold(e.target.value)}
            placeholder="Threshold value..."
            className="flex-1 bg-[#080C12] border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-white font-mono outline-none"
          />
          <label className="flex items-center gap-1 text-[10px] text-slate-300 shrink-0 cursor-pointer">
            <input
              type="checkbox"
              checked={alertSendTg}
              onChange={(e) => setAlertSendTg(e.target.checked)}
              className="accent-sky-400"
            />
            TG
          </label>
          <button
            type="button"
            onClick={handleAddAlertRule}
            className="px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            Add
          </button>
        </div>

        {alertRules.length > 0 && (
          <div className="space-y-1 max-h-36 overflow-y-auto pt-1">
            {alertRules.map((r) => (
              <div key={r.id} className="bg-[#080C12] border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between text-[10px] font-mono">
                <div className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={r.enabled}
                    onChange={() =>
                      onChangeAlertRules(alertRules.map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)))
                    }
                    className="accent-emerald-400"
                  />
                  <span className="truncate text-slate-200">{r.symbol} · {r.label}</span>
                  {r.sendTelegram && <span className="text-sky-400 text-[9px]">TG</span>}
                </div>
                <button
                  type="button"
                  onClick={() => onChangeAlertRules(alertRules.filter((x) => x.id !== r.id))}
                  className="text-slate-500 hover:text-rose-400 cursor-pointer ml-2"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Triggered Alerts Feed */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-white uppercase tracking-wider">
            Triggered Alerts ({triggeredAlerts.length})
          </span>
          <div className="flex items-center gap-1.5">
            {onToggleAudio && (
              <button
                type="button"
                onClick={() => {
                  onToggleAudio();
                  if (!audioEnabled) playDeltaRiverAlertChime('BUY');
                }}
                className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
                  audioEnabled
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-[#080C12] border-slate-700 text-slate-400'
                }`}
              >
                Sound {audioEnabled ? 'ON' : 'OFF'}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleSendTestTelegram(`Test ping for ${symbol} @ $${fmtPrice(livePrice)}`)}
              className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              Test TG
            </button>
            {triggeredAlerts.length > 0 && (
              <button
                type="button"
                onClick={onClearTriggeredAlerts}
                className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        {triggeredAlerts.length === 0 ? (
          <div className="text-[11px] text-slate-500 font-mono py-2 text-center">
            No alerts triggered yet in this session.
          </div>
        ) : (
          <div className="space-y-1 max-h-36 overflow-y-auto">
            {triggeredAlerts.map((a) => (
              <div key={a.id} className="bg-[#080C12] border border-slate-800 rounded-lg px-2.5 py-1.5 text-[10px] font-mono">
                <div className="flex items-center justify-between text-amber-300">
                  <span>{a.type}</span>
                  <span className="text-slate-500">{new Date(a.ts).toISOString().slice(11, 19)} UTC</span>
                </div>
                <div className="text-slate-200 mt-0.5">{a.message}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Chart Screenshot Notifications */}
      <div className="bg-[#0F1622] border border-slate-800 rounded-xl p-3 space-y-2.5">
        <div className="text-[11px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
          <Camera className="w-3.5 h-3.5 text-emerald-400" />
          Chart Screenshot Export & Telegram Relay
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-[10px] font-bold">
          <button
            type="button"
            onClick={generateScreenshot}
            className="py-2 rounded-lg bg-[#080C12] border border-slate-700 text-slate-200 hover:text-white flex items-center justify-center gap-1 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            Capture
          </button>
          <button
            type="button"
            onClick={handleDownloadScreenshot}
            className="py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 flex items-center justify-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            PNG
          </button>
          <button
            type="button"
            disabled={sendingPhoto}
            onClick={handleSendScreenshotTelegram}
            className="py-2 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-300 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            {sendingPhoto ? '...' : 'Send TG'}
          </button>
        </div>

        {screenshotDataUrl && (
          <img
            src={screenshotDataUrl}
            alt={`${symbol} DeltaRiver snapshot`}
            className="w-full rounded-lg border border-slate-800"
          />
        )}

        {tgStatus && (
          <div className="text-[10px] font-mono text-sky-300">{tgStatus}</div>
        )}
      </div>
    </div>
  );
};
