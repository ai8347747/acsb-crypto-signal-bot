import React, { useState } from 'react';
import { Download, Smartphone, Share, PlusSquare, X, CheckCircle2 } from 'lucide-react';
import { usePWAInstall, useOnlineStatus } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'card' | 'button' | 'compact';
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'button',
  className = ''
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showInstructions, setShowInstructions] = useState(false);
  const [justInstalled, setJustInstalled] = useState(false);

  // Suppress install button when already running in standalone installed mode
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) {
        setJustInstalled(true);
      }
      return;
    }
    setShowInstructions(true);
  };

  return (
    <>
      {variant === 'card' ? (
        <button
          type="button"
          onClick={handleClick}
          className={`w-full bg-gradient-to-r from-blue-600/20 to-emerald-500/15 border border-blue-500/35 hover:border-blue-400 p-4 rounded-2xl flex items-center justify-between text-left transition-all cursor-pointer ${className}`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-emerald-400 flex items-center justify-center text-white shadow-lg shadow-blue-600/25">
              {justInstalled ? <CheckCircle2 className="w-5 h-5" /> : <Download className="w-5 h-5" />}
            </div>
            <div>
              <div className="font-bold text-sm text-white">
                {justInstalled ? 'App Installed' : 'Download / Install App'}
              </div>
              <div className="text-[11px] text-[#94A3B8]">
                {isIOS
                  ? 'Add ACSB to iPhone Home Screen'
                  : 'Install native standalone mobile app'}
              </div>
            </div>
          </div>
          <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-blue-500/20 text-blue-300 border border-blue-500/30">
            PWA
          </span>
        </button>
      ) : variant === 'compact' ? (
        <button
          type="button"
          onClick={handleClick}
          className={`flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-3 py-1.5 rounded-xl transition-all cursor-pointer ${className}`}
        >
          <Download className="w-3.5 h-3.5" />
          <span>Install App</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          className={`w-full py-3 px-5 bg-[#111827] border border-blue-500/35 hover:border-blue-400 hover:bg-slate-800/80 text-blue-300 hover:text-white font-semibold rounded-2xl text-sm flex items-center justify-center gap-2.5 transition-all cursor-pointer ${className}`}
        >
          <Download className="w-4 h-4 text-emerald-400" />
          <span>Download / Install App</span>
        </button>
      )}

      {showInstructions && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShowInstructions(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-[#111827] border border-slate-700 p-6 shadow-2xl text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
                  <Smartphone className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <h3 className="font-bold text-base">Install ACSB Mobile App</h3>
                  <p className="text-[11px] text-[#94A3B8]">
                    {isIOS ? 'iPhone / iPad (Safari)' : 'Mobile Browser Instructions'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInstructions(false)}
                className="p-1.5 rounded-xl bg-slate-800 text-[#94A3B8] hover:text-white cursor-pointer"
                aria-label="Close install instructions"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-3 text-xs text-slate-300 bg-[#0B1120] border border-slate-800 rounded-2xl p-4">
                <div className="flex items-start gap-2.5">
                  <Share className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <p>
                    1. Tap <strong className="text-white">Share</strong> in your Safari toolbar at the bottom of the screen.
                  </p>
                </div>
                <div className="flex items-start gap-2.5">
                  <PlusSquare className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <p>
                    2. Scroll down and tap <strong className="text-white">Add to Home Screen</strong>, then confirm <strong className="text-white">Add</strong>.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-slate-300 bg-[#0B1120] border border-slate-800 rounded-2xl p-4">
                <p>
                  <strong className="text-white">Android (Chrome / Edge):</strong> Open the browser menu (<strong className="text-white">⋮</strong>) and tap <strong className="text-white">Install app</strong> or <strong className="text-white">Add to Home screen</strong>.
                </p>
                <p>
                  <strong className="text-white">iOS (Safari):</strong> Tap <strong className="text-white">Share &gt; Add to Home Screen</strong>.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowInstructions(false)}
              className="mt-5 w-full py-3 rounded-2xl bg-gradient-to-r from-blue-600 to-blue-500 text-white font-bold text-sm cursor-pointer"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full bg-amber-500/95 px-3.5 py-1.5 text-xs font-bold text-slate-950 shadow-lg backdrop-blur-md">
      <span className="h-2 w-2 rounded-full bg-slate-950 animate-pulse" />
      <span>Offline Mode — Cached app shell active</span>
    </div>
  );
};
