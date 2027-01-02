import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  ShieldCheck,
  RefreshCw,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Unplug,
  Zap,
  ArrowRight
} from 'lucide-react';
import { ScreenType } from '../types';
import {
  useTradingSettings,
  SupportedExchangeId
} from '../context/TradingSettingsContext';

interface AutoTradingScreenProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

const INVEST_PRESETS = [0.1, 1, 5, 10, 25, 50];
const LEVERAGE_PRESETS = [3, 5, 10, 20, 30, 50];

export const AutoTradingScreen: React.FC<AutoTradingScreenProps> = ({ setCurrentScreen }) => {
  const {
    selectedExchange,
    investPerTradeUsd,
    defaultLeverage,
    maxOpenPositions,
    autoExecute,
    exchanges,
    orders,
    liveBinance,
    activeExchangeInfo,
    connectedCount,
    isLoading,
    refreshStatus,
    refreshLiveBinance,
    closeBinancePosition,
    protectBinancePosition,
    saveConfig,
    connectExchangeApi,
    disconnectExchangeApi
  } = useTradingSettings();

  const [closingSymbol, setClosingSymbol] = useState<string | null>(null);
  const [protectingSymbol, setProtectingSymbol] = useState<string | null>(null);
  const [posNotice, setPosNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [draftInvest, setDraftInvest] = useState<string>(String(investPerTradeUsd));
  const [draftLev, setDraftLev] = useState<number>(defaultLeverage);
  const [draftMaxOpen, setDraftMaxOpen] = useState<number>(maxOpenPositions);
  const [savingCfg, setSavingCfg] = useState(false);
  const [cfgNotice, setCfgNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [editingExchange, setEditingExchange] = useState<SupportedExchangeId>(selectedExchange);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [exNotice, setExNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setDraftInvest(String(investPerTradeUsd));
  }, [investPerTradeUsd]);

  useEffect(() => {
    setDraftLev(defaultLeverage);
  }, [defaultLeverage]);

  useEffect(() => {
    setDraftMaxOpen(maxOpenPositions);
  }, [maxOpenPositions]);

  useEffect(() => {
    setEditingExchange(selectedExchange);
  }, [selectedExchange]);

  useEffect(() => {
    void refreshStatus(true);
    void refreshLiveBinance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parsedInvest = Number(draftInvest);
  const validInvest = Number.isFinite(parsedInvest) && parsedInvest >= 0.1 && parsedInvest <= 100000 ? parsedInvest : 0;
  const previewPositionUsd = validInvest * draftLev;
  const previewTpUsd = validInvest * 0.12;
  const previewSlUsd = validInvest * 0.25;
  const previewBeUsd = validInvest * 0.005;
  const belowMinNotional = validInvest > 0 && previewPositionUsd < 5;
  const nearMinNotional = validInvest > 0 && previewPositionUsd >= 5 && previewPositionUsd < 5.5;
  const minMarginForAlt = 5 / Math.max(1, draftLev);
  const safeMarginForAlt = Math.ceil((5.35 / Math.max(1, draftLev)) * 100) / 100;

  const handleClosePosition = async (symbol: string, direction: 'LONG' | 'SHORT') => {
    setClosingSymbol(symbol);
    setPosNotice(null);
    const res = await closeBinancePosition(symbol, direction);
    setClosingSymbol(null);
    setPosNotice(
      res.ok
        ? { ok: true, text: `Closed ${symbol} ${direction} position and cleared SL/TP orders.` }
        : { ok: false, text: res.error || `Could not close ${symbol}.` }
    );
    window.setTimeout(() => setPosNotice(null), 5000);
  };

  const handleProtectPosition = async (symbol: string, direction: 'LONG' | 'SHORT') => {
    setProtectingSymbol(symbol);
    setPosNotice(null);
    const res = await protectBinancePosition(symbol, direction);
    setProtectingSymbol(null);
    setPosNotice(
      res.ok
        ? { ok: true, text: `SL/TP live on Binance for ${symbol}${res.slPrice ? ` (SL $${res.slPrice}` : ''}${res.tpPrice ? `, TP $${res.tpPrice})` : res.slPrice ? ')' : ''}.` }
        : { ok: false, text: res.error || `Could not attach SL/TP for ${symbol}.` }
    );
    window.setTimeout(() => setPosNotice(null), 6000);
  };

  const focusedExchangeMeta = exchanges.find((e) => e.id === editingExchange) || exchanges[0];

  const handleSaveConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (validInvest < 0.1) {
      setCfgNotice({ ok: false, text: 'Enter an amount between $0.10 and $100,000.' });
      return;
    }
    setSavingCfg(true);
    setCfgNotice(null);
    const res = await saveConfig({
      selectedExchange,
      investPerTradeUsd: validInvest,
      defaultLeverage: draftLev,
      maxOpenPositions: draftMaxOpen
    });
    setSavingCfg(false);
    setCfgNotice(
      res.ok
        ? { ok: true, text: `Saved: $${validInvest.toFixed(2)} per trade at ${draftLev}x leverage.` }
        : { ok: false, text: res.error || 'Could not save settings.' }
    );
    window.setTimeout(() => setCfgNotice(null), 4000);
  };

  const handleToggleAutoExecute = async () => {
    const next = !autoExecute;
    if (next && !activeExchangeInfo?.connected) {
      setCfgNotice({
        ok: false,
        text: 'Connect your Binance Futures API key below before enabling Auto-Execute.'
      });
      window.setTimeout(() => setCfgNotice(null), 4500);
      return;
    }
    const res = await saveConfig({ autoExecute: next });
    setCfgNotice(
      res.ok
        ? { ok: true, text: next ? 'Auto-execute enabled.' : 'Auto-execute paused.' }
        : { ok: false, text: res.error || 'Could not update auto-execute state.' }
    );
    window.setTimeout(() => setCfgNotice(null), 3500);
  };

  const handleConnectExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    setExNotice(null);
    const res = await connectExchangeApi({
      exchange: editingExchange,
      apiKey,
      apiSecret,
      passphrase: focusedExchangeMeta.requiresPassphrase ? passphrase : undefined
    });
    setConnecting(false);
    if (res.ok) {
      setApiKey('');
      setApiSecret('');
      setPassphrase('');
      await saveConfig({ selectedExchange: editingExchange });
      setExNotice({ ok: true, text: `${focusedExchangeMeta.name} verified and connected.` });
    } else {
      setExNotice({ ok: false, text: res.error || 'Verification failed.' });
    }
  };

  const handleDisconnectExchange = async () => {
    setExNotice(null);
    const res = await disconnectExchangeApi(editingExchange);
    if (res.ok) {
      if (autoExecute && selectedExchange === editingExchange) {
        await saveConfig({ autoExecute: false });
      }
      setExNotice({ ok: true, text: `${focusedExchangeMeta.name} disconnected.` });
    } else {
      setExNotice({ ok: false, text: res.error || 'Disconnect failed.' });
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-5 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setCurrentScreen('home')}
            className="w-10 h-10 rounded-xl bg-[#131722] border border-slate-800 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-extrabold tracking-tight text-white truncate">
              Auto-Trading
            </h1>
            <p className="text-xs text-slate-400 truncate tabular-nums">
              {connectedCount > 0 ? 'Binance Futures Connected' : 'Binance Not Connected'}
              <span className="mx-1.5">·</span>
              <span>{autoExecute ? 'Active' : 'Paused'}</span>
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            void refreshStatus(true);
            void refreshLiveBinance();
          }}
          disabled={isLoading}
          className="px-3 py-2 rounded-xl bg-[#131722] border border-slate-800 text-xs font-semibold text-slate-300 hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
          aria-label="Refresh balances"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Sync</span>
        </button>
      </div>

      <div className="space-y-4">
        {/* 1. Execution Status & Auto-Execute Toggle */}
        <section className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-bold text-white">Auto-Execute Signals</div>
              <div className="text-xs text-slate-400 mt-0.5 truncate">
                {activeExchangeInfo?.name || 'Binance Futures'}
                <span className="mx-1.5">·</span>
                <span className="tabular-nums font-mono text-slate-200">${investPerTradeUsd.toFixed(2)}</span>
                <span className="mx-1.5">·</span>
                <span className="tabular-nums font-mono text-slate-200">{defaultLeverage}x</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleToggleAutoExecute()}
              aria-label="Toggle auto-execute signals"
              className={`w-12 h-7 rounded-full transition-colors p-0.5 cursor-pointer flex items-center shrink-0 ${
                autoExecute ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-6 h-6 rounded-full bg-white shadow" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-800 text-xs">
            <div>
              <div className="text-slate-400">Available Balance</div>
              <div className="font-mono font-bold text-white text-sm mt-0.5 tabular-nums">
                {activeExchangeInfo?.connected && activeExchangeInfo.availableBalanceUsd !== null
                  ? `$${activeExchangeInfo.availableBalanceUsd.toLocaleString('en-US', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2
                    })}`
                  : '--'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Orders Placed</div>
              <div className="font-mono font-bold text-white text-sm mt-0.5 tabular-nums">
                {orders.filter((o) => o.status !== 'FAILED').length}
                <span className="text-slate-500 font-normal text-xs"> / {orders.length}</span>
              </div>
            </div>
          </div>

          {activeExchangeInfo?.lastError && (
            <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
              {activeExchangeInfo.lastError}
            </div>
          )}

          <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-800/70">
            Margin Mode: <span className="text-emerald-400 font-semibold">ISOLATED</span> · Every trade strictly uses your fixed margin (SL deducts from it, TP adds to it).
          </div>
        </section>

        {/* 1b. Live Binance Wallet, Realized PnL & Open Positions */}
        {liveBinance?.connected && (
          <section className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white">Live Binance Positions</h2>
              <span className="text-[11px] font-mono text-slate-400">
                {liveBinance.hedgeMode ? 'Hedge Mode' : 'One-Way Mode'}
              </span>
            </div>

            {liveBinance.error ? (
              <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
                {liveBinance.error}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                  <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-2.5">
                    <div className="text-[10px] text-slate-400 font-sans">Wallet</div>
                    <div className="font-bold text-white mt-0.5">${liveBinance.walletBalanceUsd.toFixed(2)}</div>
                  </div>
                  <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-2.5">
                    <div className="text-[10px] text-slate-400 font-sans">Open PnL</div>
                    <div className={`font-bold mt-0.5 ${liveBinance.unrealizedPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {liveBinance.unrealizedPnlUsd >= 0 ? '+' : ''}${liveBinance.unrealizedPnlUsd.toFixed(2)}
                    </div>
                  </div>
                  <div className="bg-[#0B0E14] border border-slate-800/80 rounded-xl p-2.5">
                    <div className="text-[10px] text-slate-400 font-sans">Net Realized</div>
                    <div className={`font-bold mt-0.5 ${liveBinance.netRealizedPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {liveBinance.netRealizedPnlUsd >= 0 ? '+' : ''}${liveBinance.netRealizedPnlUsd.toFixed(2)}
                    </div>
                  </div>
                </div>

                {posNotice && (
                  <div
                    className={`text-xs rounded-xl px-3 py-2 border ${
                      posNotice.ok
                        ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                        : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                    }`}
                  >
                    {posNotice.text}
                  </div>
                )}

                {liveBinance.positions.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-2">
                    No open Binance Futures positions right now.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {liveBinance.positions.map((pos) => (
                      <div
                        key={`${pos.symbol}-${pos.direction}`}
                        className="bg-[#0B0E14] border border-slate-800 rounded-xl p-3 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-bold text-white">{pos.symbol}</span>
                            <span className="mx-1.5 text-slate-600">·</span>
                            <span className={pos.direction === 'LONG' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                              {pos.direction} {pos.leverage}x
                            </span>
                            <span className="ml-1.5 text-[10px] text-slate-400 font-mono">
                              {pos.marginType}
                            </span>
                          </div>
                          <div className={`font-mono font-bold tabular-nums ${pos.unrealizedPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {pos.unrealizedPnlUsd >= 0 ? '+' : ''}${pos.unrealizedPnlUsd.toFixed(2)} ({pos.unrealizedRoiPct >= 0 ? '+' : ''}{pos.unrealizedRoiPct.toFixed(1)}%)
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
                          <span className="truncate">Entry ${pos.entryPrice} · Margin ${pos.isolatedMarginUsd.toFixed(2)}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {(!pos.slPrice || !pos.tpPrice) && (
                              <button
                                type="button"
                                disabled={protectingSymbol === pos.symbol}
                                onClick={() => void handleProtectPosition(pos.symbol, pos.direction)}
                                className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:text-white font-sans font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                              >
                                {protectingSymbol === pos.symbol ? 'Setting...' : 'Set SL/TP'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={closingSymbol === pos.symbol}
                              onClick={() => void handleClosePosition(pos.symbol, pos.direction)}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 hover:text-white font-sans font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              {closingSymbol === pos.symbol ? 'Closing...' : 'Close'}
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
                          <span className={pos.slPrice ? 'text-rose-300' : 'text-amber-400'}>
                            SL: {pos.slPrice ? `$${pos.slPrice}` : 'MISSING'}
                          </span>
                          <span className={pos.tpPrice ? 'text-emerald-300' : 'text-amber-400'}>
                            TP: {pos.tpPrice ? `$${pos.tpPrice}` : 'MISSING'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {liveBinance.recentRealized && liveBinance.recentRealized.length > 0 && (
                  <div className="pt-2 border-t border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-semibold text-slate-300">Realized Binance History</span>
                      <span className="font-mono tabular-nums">
                        Fees: {liveBinance.totalCommissionUsd >= 0 ? '+' : '-'}${Math.abs(liveBinance.totalCommissionUsd).toFixed(4)}
                      </span>
                    </div>
                    <div className="divide-y divide-slate-800/80 max-h-48 overflow-y-auto">
                      {liveBinance.recentRealized.slice(0, 15).map((r, idx) => (
                        <div
                          key={`${r.symbol}-${r.time}-${idx}`}
                          className="py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-bold text-white">{r.symbol}</span>
                            <span className="ml-2 text-slate-500">
                              {new Date(r.time).toLocaleString([], {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </span>
                          </div>
                          <span className={r.income >= 0 ? 'text-emerald-400 font-bold shrink-0' : 'text-rose-400 font-bold shrink-0'}>
                            {r.income >= 0 ? '+' : '-'}${Math.abs(r.income).toFixed(4)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {/* 2. Investment Per Trade & Risk Sizing */}
        <section className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">Investment Per Trade</h2>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              TP +12% / SL -25%
            </span>
          </div>

          <form onSubmit={handleSaveConfig} className="space-y-3.5">
            <div>
              <label htmlFor="invest-usd-input" className="text-xs text-slate-400 block mb-1.5">
                Custom margin per trade (USDT)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-mono font-bold text-sm">
                  $
                </span>
                <input
                  id="invest-usd-input"
                  type="number"
                  min={0.1}
                  max={100000}
                  step="any"
                  value={draftInvest}
                  onChange={(e) => setDraftInvest(e.target.value)}
                  placeholder="1"
                  className="w-full bg-[#0B0E14] border border-slate-700 focus:border-blue-500 rounded-xl py-2.5 pl-8 pr-16 text-base font-mono font-bold text-white tabular-nums outline-none"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-400">
                  USDT
                </span>
              </div>
              <div className="grid grid-cols-6 gap-1.5 mt-2">
                {INVEST_PRESETS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setDraftInvest(String(amt))}
                    className={`py-1.5 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      validInvest === amt
                        ? 'bg-blue-600 text-white'
                        : 'bg-[#0B0E14] border border-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1.5">Leverage</label>
                <div className="grid grid-cols-3 gap-1">
                  {LEVERAGE_PRESETS.map((lev) => (
                    <button
                      key={lev}
                      type="button"
                      onClick={() => setDraftLev(lev)}
                      className={`py-2 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer ${
                        draftLev === lev
                          ? 'bg-blue-600 text-white'
                          : 'bg-[#0B0E14] border border-slate-800 text-slate-300 hover:text-white'
                      }`}
                    >
                      {lev}x
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="max-open-select" className="text-xs text-slate-400 block mb-1.5">
                  Max Open Trades
                </label>
                <select
                  id="max-open-select"
                  value={draftMaxOpen}
                  onChange={(e) => setDraftMaxOpen(Number(e.target.value))}
                  className="w-full h-[76px] bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl px-3 text-sm font-mono font-bold text-white outline-none"
                >
                  {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? 'trade' : 'trades'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live Risk / Reward Dollar Preview */}
            <div className="grid grid-cols-4 gap-2 pt-3 border-t border-slate-800 text-xs font-mono tabular-nums">
              <div>
                <div className="text-[11px] text-slate-400 font-sans">Position</div>
                <div className="font-bold text-white mt-0.5">
                  ${previewPositionUsd < 10 ? previewPositionUsd.toFixed(2) : previewPositionUsd.toFixed(0)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-sans">TP +12%</div>
                <div className="font-bold text-emerald-400 mt-0.5">+${previewTpUsd.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-sans">SL -25%</div>
                <div className="font-bold text-rose-400 mt-0.5">-${previewSlUsd.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400 font-sans">BE Lock</div>
                <div className="font-bold text-sky-400 mt-0.5">+${previewBeUsd.toFixed(2)}</div>
              </div>
            </div>

            {belowMinNotional && (
              <div className="text-xs rounded-xl px-3 py-2 border bg-amber-500/10 border-amber-500/35 text-amber-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Binance USD-M Futures requires at least <strong>$5</strong> order size on altcoins ($20 ETH, $50 BTC). At {draftLev}x, enter at least <strong>${minMarginForAlt.toFixed(2)}</strong> margin (or raise leverage to 50x for $0.10).
                </span>
              </div>
            )}

            {nearMinNotional && (
              <div className="text-xs rounded-xl px-3 py-2 border bg-sky-500/10 border-sky-500/35 text-sky-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-sky-400" />
                <span>
                  At <strong>${validInvest.toFixed(2)} × {draftLev}x = ${previewPositionUsd.toFixed(2)}</strong>, lot-size rounding on pairs like BNB or SOL can drop the order slightly below Binance&apos;s $5 minimum (e.g. $4.63). To clear every altcoin reliably, use <strong>${safeMarginForAlt.toFixed(2)}</strong> at {draftLev}x or <strong>10x</strong> leverage ($1.00 isolated margin still caps your max loss to $1).
                </span>
              </div>
            )}

            {draftLev >= 20 && (
              <div className="text-[11px] rounded-xl px-3 py-2 border bg-rose-500/10 border-rose-500/30 text-rose-300">
                High leverage ({draftLev}x): liquidation happens near a {(100 / draftLev).toFixed(1)}% move, which tightens room for normal volatility.
              </div>
            )}

            {cfgNotice && (
              <div
                className={`text-xs rounded-xl px-3 py-2 border flex items-center gap-2 ${
                  cfgNotice.ok
                    ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                }`}
              >
                {cfgNotice.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{cfgNotice.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={savingCfg}
              className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-sm font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {savingCfg ? 'Saving...' : 'Save Trade Size & Risk'}
            </button>
          </form>
        </section>

        {/* 3. Live Binance Futures API Connection */}
        <section className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">Binance Futures API</h2>
            <span className={`text-xs font-semibold ${focusedExchangeMeta.connected ? 'text-emerald-400' : 'text-slate-400'}`}>
              {focusedExchangeMeta.connected ? 'Connected' : 'Not Connected'}
            </span>
          </div>

          <div className="flex items-center justify-between text-xs pt-1">
            <div>
              <div className="font-bold text-white">{focusedExchangeMeta.name}</div>
              <div className="text-slate-400">{focusedExchangeMeta.futuresLabel}</div>
            </div>
            <div className="text-right">
              <div
                className={`font-semibold ${
                  focusedExchangeMeta.connected ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {focusedExchangeMeta.connected ? 'Connected' : 'Not Connected'}
              </div>
              {focusedExchangeMeta.connected && focusedExchangeMeta.maskedKey && (
                <div className="font-mono text-[11px] text-slate-400">
                  {focusedExchangeMeta.maskedKey}
                </div>
              )}
            </div>
          </div>

          {focusedExchangeMeta.connected && (
            <div className="flex items-center justify-between bg-[#0B0E14] border border-slate-800 rounded-xl px-3 py-2.5 text-xs">
              <div>
                <span className="text-slate-400">USDT Available: </span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums">
                  {focusedExchangeMeta.availableBalanceUsd !== null
                    ? `$${focusedExchangeMeta.availableBalanceUsd.toLocaleString('en-US', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2
                      })}`
                    : '--'}
                </span>
                <span className="text-slate-500 ml-2">
                  ({focusedExchangeMeta.source === 'env' ? 'Env Secret' : 'Session'})
                </span>
              </div>
              {focusedExchangeMeta.source === 'session' && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectExchange()}
                  className="text-rose-400 hover:text-rose-300 font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  <span>Disconnect</span>
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleConnectExchange} className="space-y-2.5">
            <input
              type="text"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={`${focusedExchangeMeta.name} API Key`}
              autoComplete="off"
              className="w-full bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl px-3 py-2.5 text-xs text-white font-mono outline-none placeholder:text-slate-500"
              required
            />
            <div className="relative">
              <input
                type={showSecret ? 'text' : 'password'}
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                placeholder={`${focusedExchangeMeta.name} API Secret`}
                autoComplete="new-password"
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl px-3 py-2.5 pr-10 text-xs text-white font-mono outline-none placeholder:text-slate-500"
                required
              />
              <button
                type="button"
                onClick={() => setShowSecret((s) => !s)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                aria-label={showSecret ? 'Hide secret' : 'Show secret'}
              >
                {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {focusedExchangeMeta.requiresPassphrase && (
              <input
                type={showSecret ? 'text' : 'password'}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={`${focusedExchangeMeta.name} API Passphrase`}
                autoComplete="new-password"
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-blue-500 rounded-xl px-3 py-2.5 text-xs text-white font-mono outline-none placeholder:text-slate-500"
                required
              />
            )}

            {exNotice && (
              <div
                className={`text-xs rounded-xl px-3 py-2 border flex items-center gap-2 ${
                  exNotice.ok
                    ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                }`}
              >
                {exNotice.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{exNotice.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={connecting}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {connecting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Verifying...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Verify & Connect {focusedExchangeMeta.name}</span>
                </>
              )}
            </button>
          </form>

          <div className="flex items-start justify-between gap-2 text-[11px] text-slate-400 pt-1">
            <span>
              Keys stay strictly server-side (never saved in browser storage). Keep withdrawal permission OFF.
            </span>
            <a
              href={focusedExchangeMeta.apiDocsUrl}
              target="_blank"
              rel="noreferrer"
              className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
            >
              <span>API</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </section>

        {/* 4. Real Order Execution History */}
        <section className="bg-[#131722] border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">Executed Orders</h2>
            <button
              type="button"
              onClick={() => setCurrentScreen('signals')}
              className="text-xs text-blue-400 hover:text-blue-300 font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Trade Signals</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {orders.length === 0 ? (
            <div className="text-center py-6 space-y-2 border-t border-slate-800">
              <p className="text-xs text-slate-400">No orders placed yet.</p>
              <button
                type="button"
                onClick={() => setCurrentScreen('signals')}
                className="px-4 py-2 bg-[#0B0E14] border border-slate-700 hover:border-slate-500 rounded-xl text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-emerald-400" />
                <span>Open Signals Tab</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-800 border-t border-slate-800">
              {orders.slice(0, 15).map((ord) => (
                <div key={ord.id} className="py-2.5 flex items-start justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-bold text-white truncate">
                      {ord.symbol}
                      <span className="mx-1.5 text-slate-600">·</span>
                      <span className={ord.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}>
                        {ord.direction} {ord.leverage}x
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                      {ord.exchangeName} · ${ord.marginUsd.toFixed(2)} {ord.marginMode || 'ISOLATED'} · {ord.source || 'MANUAL'}
                      {ord.exchangeOrderId ? ` · #${ord.exchangeOrderId.slice(-8)}` : ''}
                    </div>
                    {ord.status !== 'FAILED' && (
                      <div className="flex items-center gap-2.5 mt-0.5 text-[10px] font-mono">
                        <span className={ord.slStatus === 'LIVE' ? 'text-emerald-400' : ord.slStatus === 'FAILED' ? 'text-amber-400' : 'text-slate-500'}>
                          SL: {ord.slStatus || 'NONE'}
                        </span>
                        <span className={ord.tpStatus === 'LIVE' ? 'text-emerald-400' : ord.tpStatus === 'FAILED' ? 'text-amber-400' : 'text-slate-500'}>
                          TP: {ord.tpStatus || 'NONE'}
                        </span>
                      </div>
                    )}
                    {ord.protectionWarning && (
                      <div className="text-[11px] text-amber-300 mt-0.5 break-words">{ord.protectionWarning}</div>
                    )}
                    {ord.error && (
                      <div className="text-[11px] text-rose-400 mt-0.5 break-words">{ord.error}</div>
                    )}
                  </div>
                  <span
                    className={`font-mono font-bold text-[11px] shrink-0 whitespace-nowrap ${
                      ord.status === 'FAILED' ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {ord.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
