import React, { useState, useRef, useEffect } from 'react';
import { CreditCard, CheckCircle2, ArrowRight, ArrowLeft } from 'lucide-react';
import { ScreenType } from '../types';

interface PaymentProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const PaymentScreen: React.FC<PaymentProps> = ({ setCurrentScreen }) => {
  const [method, setMethod] = useState<'binance' | 'stripe' | 'bkash' | 'nagad'>('binance');
  const [success, setSuccess] = useState(false);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const handlePay = () => {
    setSuccess(true);
    if (redirectTimerRef.current) {
      clearTimeout(redirectTimerRef.current);
    }
    redirectTimerRef.current = setTimeout(() => {
      setCurrentScreen('home');
    }, 2000);
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCurrentScreen('vip')}
            className="w-10 h-10 rounded-2xl bg-[#111827] border border-slate-800 flex items-center justify-center text-[#94A3B8] hover:text-white cursor-pointer"
            title="Back to VIP Plans"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <CreditCard className="w-6 h-6 text-blue-400" /> Secure Payment
            </h1>
            <p className="text-xs text-[#94A3B8]">Choose your preferred payment gateway</p>
          </div>
        </div>
      </div>

      {success ? (
        <div className="bg-emerald-500/10 border border-emerald-500/30 p-8 rounded-3xl text-center my-12">
          <CheckCircle2 className="w-16 h-16 text-emerald-400 mx-auto mb-4 animate-bounce" />
          <h2 className="text-2xl font-bold text-emerald-400 mb-2">Payment Successful!</h2>
          <p className="text-xs text-[#94A3B8]">Welcome to VIP Golden Membership. Your bot access has been upgraded instantly.</p>
        </div>
      ) : (
        <>
          <div className="space-y-3 mb-6">
            {[
              { id: 'binance', label: 'Binance Pay', desc: 'Instant crypto checkout (USDT / BTC)' },
              { id: 'stripe', label: 'Stripe / Credit Card', desc: 'Visa, MasterCard, Apple Pay' },
              { id: 'bkash', label: 'bKash Mobile Banking', desc: 'Automated Bangladeshi Gateway' },
              { id: 'nagad', label: 'Nagad Wallet', desc: 'Fast mobile financial payment' }
            ].map((m) => (
              <div
                key={m.id}
                onClick={() => setMethod(m.id as any)}
                className={`p-4 rounded-3xl border cursor-pointer transition-all flex items-center justify-between ${
                  method === m.id ? 'bg-blue-600/20 border-blue-500' : 'bg-[#111827] border-slate-800'
                }`}
              >
                <div>
                  <div className="font-bold text-sm">{m.label}</div>
                  <div className="text-xs text-[#94A3B8]">{m.desc}</div>
                </div>
                <div className={`w-5 h-5 rounded-full border flex items-center justify-center ${method === m.id ? 'border-blue-400 bg-blue-500 text-white text-xs' : 'border-slate-700'}`}>
                  {method === m.id && '✓'}
                </div>
              </div>
            ))}
          </div>

          <div className="bg-[#111827] border border-slate-800 p-4 rounded-3xl mb-6">
            <div className="flex justify-between text-sm mb-2">
              <span className="text-[#94A3B8]">VIP Subscription (1 Month)</span>
              <span className="font-bold">$49.00</span>
            </div>
            <div className="flex justify-between text-sm pt-2 border-t border-slate-800 font-extrabold">
              <span>Total Due</span>
              <span className="text-emerald-400">$49.00</span>
            </div>
          </div>

          <button
            onClick={handlePay}
            className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Complete Secure Payment</span>
            <ArrowRight className="w-5 h-5" />
          </button>
        </>
      )}
    </div>
  );
};
