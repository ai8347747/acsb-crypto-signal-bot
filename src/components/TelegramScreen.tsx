import React, { useState } from 'react';
import {
  Send, CheckCircle2, ShieldCheck, ArrowLeft, Radio, Check,
  RefreshCw, AlertCircle, Sliders, Key, Eye, EyeOff, Unplug
} from 'lucide-react';
import { ScreenType } from '../types';
import { useSignalSync } from '../context/SignalSyncContext';

interface TelegramProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const TelegramScreen: React.FC<TelegramProps> = ({ setCurrentScreen }) => {
  const {
    telegramBotToken,
    setTelegramBotToken,
    connectedChannel,
    setConnectedChannel,
    telegramConnectionStatus,
    telegramBotUsername,
    telegramLastError,
    autoForwardSignals,
    setAutoForwardSignals,
    autoForwardTpSl,
    setAutoForwardTpSl,
    includeRiskMetrics,
    setIncludeRiskMetrics,
    testTelegramConnection,
    disconnectTelegram,
    telegramFeed
  } = useSignalSync();

  const [showToken, setShowToken] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const handleTestConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!telegramBotToken.trim()) {
      setTestFeedback({ ok: false, text: 'Please enter your Telegram Bot Token from @BotFather.' });
      return;
    }
    if (!connectedChannel.trim()) {
      setTestFeedback({ ok: false, text: 'Please enter a Target Channel Username (@channel) or Chat ID (-100...).' });
      return;
    }

    setIsTesting(true);
    setTestFeedback(null);

    const res = await testTelegramConnection(telegramBotToken, connectedChannel);
    setIsTesting(false);

    if (res.ok) {
      setTestFeedback({
        ok: true,
        text: `Connected ✅ Sent "Connected to Amtola Crypto Signal Bot (ACSB) ✅" to ${res.chatUsername || connectedChannel} (Msg #${res.messageId || 'OK'})`
      });
    } else {
      setTestFeedback({
        ok: false,
        text: `Error: ${res.error || 'Could not send message. Verify Bot Token and ensure bot is Admin in channel.'}`
      });
    }
  };

  const handleDisconnect = () => {
    disconnectTelegram();
    setTestFeedback(null);
  };

  const deliveredCount = telegramFeed.filter(log => log.deliveryStatus === 'Delivered').length;
  const isConn = telegramConnectionStatus === 'CONNECTED';
  const isErr = telegramConnectionStatus === 'ERROR';

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white pb-28 px-4 pt-6 max-w-md mx-auto relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-80 h-80 bg-sky-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 left-0 w-80 h-80 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Header with Back Navigation */}
      <div className="flex items-center justify-between mb-4 z-10 relative">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setCurrentScreen('profile')}
            className="w-10 h-10 rounded-2xl bg-[#131722] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer transition-colors"
            title="Back to Profile"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl font-black tracking-tight text-white flex items-center gap-2">
              <Send className="w-5 h-5 text-sky-400" /> Telegram Integration
            </h1>
            <p className="text-xs text-[#94A3B8]">Live Bot API signal & TP/SL forwarding</p>
          </div>
        </div>
        <span className={`text-xs px-2.5 py-1 rounded-xl font-bold flex items-center gap-1 border ${
          isConn
            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
            : isErr
            ? 'bg-rose-500/15 border-rose-500/30 text-rose-400'
            : 'bg-slate-800/70 border-slate-700 text-slate-300'
        }`}>
          <Radio className={`w-3 h-3 ${isConn ? 'animate-pulse text-emerald-400' : isErr ? 'text-rose-400' : 'text-slate-400'}`} />
          <span>{isConn ? 'Connected' : isErr ? 'Error' : 'Standby'}</span>
        </span>
      </div>

      {/* TOP SECTION: Live Bot Connection Status Card */}
      <div className={`bg-[#131722]/90 border p-4 rounded-3xl mb-4 backdrop-blur-md shadow-xl z-10 relative ${
        isConn ? 'border-emerald-500/40' : isErr ? 'border-rose-500/40' : 'border-slate-800'
      }`}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-11 h-11 rounded-2xl p-[2px] shadow-lg shrink-0 ${
              isConn ? 'bg-gradient-to-tr from-emerald-500 to-sky-500' : isErr ? 'bg-gradient-to-tr from-rose-500 to-amber-500' : 'bg-slate-700'
            }`}>
              <div className="w-full h-full bg-[#0B0E14] rounded-[14px] flex items-center justify-center text-sky-400">
                <Send className="w-5 h-5" />
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-sm text-white truncate">
                  {telegramBotUsername || 'Telegram Bot API'}
                </span>
                <span className="bg-sky-500/20 text-sky-300 text-[9px] font-black px-1.5 py-0.5 rounded shrink-0">
                  Live API
                </span>
              </div>
              {isConn ? (
                <div className="text-xs text-emerald-400 font-semibold flex items-center gap-1 mt-0.5 truncate">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">Connected to {connectedChannel}</span>
                </div>
              ) : isErr ? (
                <div className="text-xs text-rose-400 font-semibold flex items-center gap-1 mt-0.5 truncate">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span className="truncate">{telegramLastError || 'Connection Error'}</span>
                </div>
              ) : (
                <div className="text-xs text-[#94A3B8] mt-0.5 truncate">
                  Enter your @BotFather token & channel below
                </div>
              )}
            </div>
          </div>

          {isConn && (
            <button
              onClick={handleDisconnect}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-400 border border-rose-500/30 hover:bg-rose-500/25 transition-all cursor-pointer flex items-center gap-1 shrink-0"
              title="Disconnect active session"
            >
              <Unplug className="w-3.5 h-3.5" />
              <span>Disconnect</span>
            </button>
          )}
        </div>

        {/* Real Connection Metrics */}
        <div className="grid grid-cols-3 gap-2 bg-[#0B0E14] p-3 rounded-2xl border border-slate-800 text-center text-xs">
          <div>
            <div className="text-[10px] text-[#94A3B8]">API Status</div>
            <div className={`font-bold mt-0.5 ${isConn ? 'text-emerald-400' : isErr ? 'text-rose-400' : 'text-slate-400'}`}>
              {isConn ? 'Connected' : isErr ? 'Error' : 'Not Tested'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Target Channel</div>
            <div className="font-bold text-sky-400 mt-0.5 truncate px-1 font-mono text-[11px]">
              {connectedChannel || 'Not Set'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Sent Alerts</div>
            <div className="font-bold text-white mt-0.5">{deliveredCount} Live</div>
          </div>
        </div>
      </div>

      {/* SECTION 2: Real Bot & Channel Configuration Form */}
      <div className="bg-[#131722]/90 border border-slate-800 p-4 rounded-3xl mb-4 backdrop-blur-md shadow-xl z-10 relative">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${isConn ? 'bg-emerald-400 animate-pulse' : 'bg-sky-400'}`} />
            <h2 className="text-sm font-extrabold text-white">Bot & Channel Configuration</h2>
          </div>
          <span className="text-[10px] bg-blue-500/15 text-blue-300 px-2 py-0.5 rounded-full border border-blue-500/30 font-semibold">
            Saved Locally
          </span>
        </div>
        <p className="text-xs text-[#94A3B8] mb-3.5 leading-relaxed">
          Configure your Telegram Bot Token and Target Channel. Signals and live Binance TP/SL hits will be pushed directly to Telegram in real time.
        </p>

        {/* Connection Test Result Banner */}
        {testFeedback && (
          <div
            className={`rounded-2xl p-3 mb-3 text-xs flex items-start gap-2 border ${
              testFeedback.ok
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
            }`}
          >
            {testFeedback.ok ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            )}
            <span className="font-semibold leading-snug break-words">{testFeedback.text}</span>
          </div>
        )}

        <form onSubmit={handleTestConnection} className="space-y-3 mb-3">
          {/* Telegram Bot Token */}
          <div>
            <label className="text-[11px] font-semibold text-slate-300 mb-1 flex items-center gap-1.5">
              <Key className="w-3 h-3 text-sky-400" />
              <span>Telegram Bot Token (from @BotFather)</span>
            </label>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                value={telegramBotToken}
                onChange={(e) => {
                  setTelegramBotToken(e.target.value);
                  if (testFeedback) setTestFeedback(null);
                }}
                placeholder="123456789:ABCdefGHIjklMNOpqrsTUVwxyz"
                className="w-full bg-[#0B0E14] border border-slate-800 focus:border-sky-500 focus:ring-1 focus:ring-sky-500/50 rounded-2xl py-3 pl-3.5 pr-10 text-xs text-white outline-none transition-all placeholder:text-slate-600 font-mono"
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setShowToken(!showToken)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                title={showToken ? 'Hide Bot Token' : 'Show Bot Token'}
              >
                {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Target Channel Username or Chat ID */}
          <div>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1">
              Target Channel Username or Chat ID
            </label>
            <input
              type="text"
              value={connectedChannel}
              onChange={(e) => {
                setConnectedChannel(e.target.value);
                if (testFeedback) setTestFeedback(null);
              }}
              placeholder="e.g., @MyChannel or -1001234567890"
              className="w-full bg-[#0B0E14] border border-slate-800 focus:border-sky-500 focus:ring-1 focus:ring-sky-500/50 rounded-2xl py-3 px-3.5 text-xs text-white outline-none transition-all placeholder:text-slate-600 font-mono"
            />
          </div>

          <button
            type="submit"
            disabled={isTesting}
            className="w-full py-3 rounded-2xl text-xs font-bold bg-gradient-to-r from-sky-500 to-emerald-500 hover:from-sky-400 hover:to-emerald-400 text-slate-950 shadow-lg shadow-sky-500/20 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
          >
            {isTesting ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin text-slate-950" />
                <span>Sending Test Message via Telegram API...</span>
              </>
            ) : (
              <>
                <Check className="w-4 h-4 text-slate-950" />
                <span>Test Connection</span>
              </>
            )}
          </button>
        </form>

        <div className="text-[10px] text-slate-400 bg-[#0B0E14] p-2.5 rounded-xl border border-slate-800/80 flex items-start gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
          <span>
            Add your bot as an <strong className="text-slate-200">Administrator</strong> in your Telegram channel with <strong className="text-slate-200">Post Messages</strong> permission enabled.
          </span>
        </div>
      </div>

      {/* SECTION 3: Real-Time Forwarding Rules (Toggles) */}
      <div className="bg-[#131722]/90 border border-slate-800 p-4 rounded-3xl mb-4 backdrop-blur-md shadow-xl z-10 relative">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8] mb-3 flex items-center gap-1.5">
          <Sliders className="w-3.5 h-3.5 text-sky-400" /> Real-Time Forwarding Rules
        </h3>

        <div className="space-y-3">
          {/* Toggle 1: Auto-forward Signals to this Channel */}
          <div className="flex items-center justify-between p-2.5 rounded-2xl bg-[#0B0E14] border border-slate-800">
            <div className="pr-2">
              <div className="text-xs font-bold text-white">Auto-forward Signals to this Channel</div>
              <div className="text-[10px] text-[#94A3B8]">Send Pair, Direction, Leverage (5x), Entry, +5.5% Net Target &amp; -8% SL (BE @ +3.2%) instantly</div>
            </div>
            <button
              type="button"
              onClick={() => setAutoForwardSignals(!autoForwardSignals)}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center shrink-0 ${
                autoForwardSignals ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md transform transition-transform" />
            </button>
          </div>

          {/* Toggle 2: Auto-forward TP/SL/BE Hits */}
          <div className="flex items-center justify-between p-2.5 rounded-2xl bg-[#0B0E14] border border-slate-800">
            <div className="pr-2">
              <div className="text-xs font-bold text-white">Auto-forward +5.5% Target / SL / BE Hits</div>
              <div className="text-[10px] text-[#94A3B8]">Send real-time +5.5% Net ROI ✅ / BE 🔒 / SL ❌ updates with Net ROI &amp; Duration</div>
            </div>
            <button
              type="button"
              onClick={() => setAutoForwardTpSl(!autoForwardTpSl)}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center shrink-0 ${
                autoForwardTpSl ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md transform transition-transform" />
            </button>
          </div>

          {/* Toggle 3: Include Risk & Margin Parameters */}
          <div className="flex items-center justify-between p-2.5 rounded-2xl bg-[#0B0E14] border border-slate-800">
            <div className="pr-2">
              <div className="text-xs font-bold text-white">Include Risk & Margin Parameters</div>
              <div className="text-[10px] text-[#94A3B8]">Include margin, position size, R:R & AI confidence score</div>
            </div>
            <button
              type="button"
              onClick={() => setIncludeRiskMetrics(!includeRiskMetrics)}
              className={`w-12 h-6 rounded-full transition-colors p-0.5 cursor-pointer flex items-center shrink-0 ${
                includeRiskMetrics ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <div className="w-5 h-5 rounded-full bg-white shadow-md transform transition-transform" />
            </button>
          </div>
        </div>
      </div>

      {/* SECTION 4: Real Telegram Bot API Delivery Logs */}
      <div className="bg-[#131722]/90 border border-slate-800 p-4 rounded-3xl backdrop-blur-md shadow-xl z-10 relative">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8]">
            Telegram API Delivery Logs
          </h3>
          <span className="text-[10px] text-emerald-400 font-mono font-semibold flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> Real Dispatch
          </span>
        </div>

        {telegramFeed.length === 0 ? (
          <div className="bg-[#0B0E14] border border-slate-800/90 rounded-2xl p-5 text-center text-xs text-[#94A3B8]">
            No Telegram messages dispatched yet. Enter your Bot Token and Channel above, then click <strong className="text-white">Test Connection</strong>.
          </div>
        ) : (
          <div className="space-y-2 text-xs">
            {telegramFeed.slice(0, 10).map((log) => {
              const isError = log.deliveryStatus === 'Error';
              const tag =
                log.type === 'TEST'
                  ? '[TEST]'
                  : log.type === 'TP'
                  ? '[TP HIT]'
                  : log.type === 'SL'
                  ? '[SL HIT]'
                  : '[SIGNAL]';
              const tagColor = isError
                ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                : log.type === 'TEST'
                ? 'bg-sky-500/20 text-sky-400 border-sky-500/30'
                : log.type === 'TP'
                ? 'bg-blue-500/20 text-blue-400 border-blue-500/30'
                : log.type === 'SL'
                ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                : 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30';

              return (
                <div
                  key={log.id}
                  className="bg-[#0B0E14] p-3 rounded-2xl border border-slate-800/90 flex justify-between items-start gap-2 hover:border-slate-700 transition-colors"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold border ${tagColor}`}>
                        {tag}
                      </span>
                      <span className="font-bold text-white truncate">{log.message}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono truncate">
                      {log.profitText}
                    </div>
                    <div className="text-[10px] font-mono truncate">
                      {isError ? (
                        <span className="text-rose-400">{log.errorMessage || log.periodText}</span>
                      ) : (
                        <span className="text-sky-400">
                          {log.channel ? `Sent to ${log.channel}` : log.periodText}
                          {log.messageId ? ` • Msg #${log.messageId}` : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-[10px] text-slate-400">{log.timestamp}</div>
                    <div className={`text-[9px] font-mono font-semibold ${isError ? 'text-rose-400' : 'text-emerald-400'}`}>
                      {log.deliveryStatus || 'Logged'}
                      {log.latencyMs ? ` • ${log.latencyMs}ms` : ''}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
