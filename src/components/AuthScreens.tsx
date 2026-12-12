import React, { useState } from 'react';
import { Bot, Mail, Lock, ArrowRight, ShieldCheck, User, KeyRound, CheckCircle2 } from 'lucide-react';
import { ScreenType } from '../types';

interface AuthProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const LoginScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  const [email, setEmail] = useState('trader@amtola.io');
  const [password, setPassword] = useState('••••••••••••');
  const [remember, setRemember] = useState(true);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    setCurrentScreen('home');
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col justify-between p-6 relative overflow-hidden">
      <div className="absolute top-10 right-10 w-72 h-72 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="pt-6 z-10 flex items-center justify-between">
        <div className="flex items-center gap-2 cursor-pointer" onClick={() => setCurrentScreen('splash')}>
          <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
            <Bot className="w-6 h-6 text-emerald-400" />
          </div>
          <span className="font-bold text-lg tracking-tight">ACSB</span>
        </div>
        <button 
          onClick={() => setCurrentScreen('home')}
          className="text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3 py-1.5 rounded-xl border border-slate-800"
        >
          Skip to App
        </button>
      </div>

      <div className="z-10 max-w-sm w-full mx-auto my-auto py-6">
        <div className="mb-8">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-blue-600 to-emerald-400 flex items-center justify-center mb-4 shadow-lg shadow-blue-500/20">
            <Bot className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold mb-1">Welcome Back 👋</h1>
          <p className="text-[#94A3B8] text-sm">Sign in to access AI trading signals and live scanner.</p>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Email Address</label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none transition-all"
                placeholder="name@example.com"
              />
            </div>
          </div>

          <div>
            <div className="flex justify-between items-center mb-1.5">
              <label className="block text-xs font-medium text-[#94A3B8]">Password</label>
              <button
                type="button"
                onClick={() => setCurrentScreen('forgot')}
                className="text-xs text-blue-400 hover:underline"
              >
                Forgot Password?
              </button>
            </div>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none transition-all"
                placeholder="••••••••"
              />
            </div>
          </div>

          <div className="flex items-center justify-between text-xs pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="w-4 h-4 rounded bg-[#111827] border-slate-800 text-blue-600 focus:ring-0 cursor-pointer"
              />
              <span className="text-[#94A3B8]">Remember Me</span>
            </label>
          </div>

          <button
            type="submit"
            className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 transition-all mt-2 cursor-pointer"
          >
            <span>Login to ACSB</span>
            <ArrowRight className="w-5 h-5" />
          </button>
        </form>

        <div className="relative my-6 text-center">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-800" />
          </div>
          <span className="relative bg-[#0B1120] px-4 text-xs text-[#94A3B8]">Or continue with</span>
        </div>

        <button
          onClick={() => setCurrentScreen('home')}
          className="w-full py-3.5 bg-[#111827] border border-slate-800 hover:bg-slate-800 text-white font-medium rounded-2xl text-sm flex items-center justify-center gap-3 transition-all cursor-pointer"
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24">
            <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"/>
            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.19v3.15C3.18 21.32 7.22 24 12 24z"/>
            <path fill="#FBBC05" d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.19C.43 8.1 0 9.99 0 12s.43 3.9 1.19 5.42l4.09-3.15z"/>
            <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.22 0 3.18 2.68 1.19 6.58l4.09 3.15c.95-2.83 3.6-4.98 6.72-4.98z"/>
          </svg>
          <span>Continue with Google</span>
        </button>

        <p className="text-center text-xs text-[#94A3B8] mt-6">
          Don't have an account?{' '}
          <button onClick={() => setCurrentScreen('register')} className="text-blue-400 font-semibold hover:underline">
            Register Now
          </button>
        </p>
      </div>

      <div className="z-10 text-center text-[11px] text-[#94A3B8]">
        AMTOLA CRYPTO SIGNAL BOT • SECURE PROTOCOL v4.2
      </div>
    </div>
  );
};

export const RegisterScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const handleRegister = (e: React.FormEvent) => {
    e.preventDefault();
    setCurrentScreen('otp');
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col justify-between p-6 relative overflow-hidden">
      <div className="pt-6 z-10 flex items-center justify-between">
        <div className="flex items-center gap-2 cursor-pointer" onClick={() => setCurrentScreen('splash')}>
          <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
            <Bot className="w-6 h-6 text-emerald-400" />
          </div>
          <span className="font-bold text-lg tracking-tight">ACSB</span>
        </div>
        <button 
          onClick={() => setCurrentScreen('login')}
          className="text-xs text-blue-400 font-medium"
        >
          Sign In
        </button>
      </div>

      <div className="z-10 max-w-sm w-full mx-auto my-auto py-6">
        <div className="mb-8">
          <h1 className="text-2xl font-bold mb-1">Create Account 🚀</h1>
          <p className="text-[#94A3B8] text-sm">Join 120,000+ traders receiving high accuracy AI signals.</p>
        </div>

        <form onSubmit={handleRegister} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Username</label>
            <div className="relative">
              <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none"
                placeholder="TraderPro99"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Email Address</label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none"
                placeholder="name@example.com"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Password</label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none"
                placeholder="At least 8 characters"
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 transition-all mt-4 cursor-pointer"
          >
            <span>Register & Verify</span>
            <ArrowRight className="w-5 h-5" />
          </button>
        </form>

        <p className="text-center text-xs text-[#94A3B8] mt-6">
          Already have an account?{' '}
          <button onClick={() => setCurrentScreen('login')} className="text-blue-400 font-semibold hover:underline">
            Login
          </button>
        </p>
      </div>

      <div className="z-10 text-center text-[11px] text-[#94A3B8]">
        By registering, you agree to ACSB Terms & Risk Disclaimer.
      </div>
    </div>
  );
};

export const ForgotPasswordScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col justify-between p-6">
      <div className="pt-6">
        <button onClick={() => setCurrentScreen('login')} className="text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3 py-1.5 rounded-xl border border-slate-800">
          ← Back to Login
        </button>
      </div>

      <div className="max-w-sm w-full mx-auto my-auto py-6">
        <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center mb-4">
          <KeyRound className="w-6 h-6 text-blue-400" />
        </div>
        <h1 className="text-2xl font-bold mb-1">Reset Password 🔑</h1>
        <p className="text-[#94A3B8] text-sm mb-6">Enter your registered email and we'll send a password reset code.</p>

        {sent ? (
          <div className="bg-emerald-500/10 border border-emerald-500/30 p-4 rounded-2xl text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto mb-2" />
            <h3 className="font-bold text-emerald-400 mb-1">Reset Link Sent!</h3>
            <p className="text-xs text-[#94A3B8]">Check your inbox for instructions to reset your password.</p>
            <button
              onClick={() => setCurrentScreen('login')}
              className="mt-4 w-full py-3 bg-[#111827] border border-slate-800 text-white rounded-xl text-xs font-semibold"
            >
              Return to Login
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); setSent(true); }} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Email Address</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none"
                  placeholder="name@example.com"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 cursor-pointer"
            >
              Send Reset Code
            </button>
          </form>
        )}
      </div>

      <div className="text-center text-[11px] text-[#94A3B8]">AMTOLA CRYPTO SIGNAL BOT</div>
    </div>
  );
};

export const OtpVerificationScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  const [code, setCode] = useState(['4', '8', '2', '9']);

  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col justify-between p-6">
      <div className="pt-6">
        <button onClick={() => setCurrentScreen('register')} className="text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3 py-1.5 rounded-xl border border-slate-800">
          ← Back
        </button>
      </div>

      <div className="max-w-sm w-full mx-auto my-auto py-6 text-center">
        <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center mx-auto mb-4">
          <ShieldCheck className="w-6 h-6 text-emerald-400" />
        </div>
        <h1 className="text-2xl font-bold mb-1">Verify Your Email 🔒</h1>
        <p className="text-[#94A3B8] text-sm mb-8">Enter the 4-digit security code sent to your email.</p>

        <div className="flex justify-center gap-4 mb-8">
          {code.map((digit, i) => (
            <input
              key={i}
              type="text"
              maxLength={1}
              value={digit}
              readOnly
              className="w-14 h-16 bg-[#111827] border border-blue-500 text-center text-2xl font-bold rounded-2xl text-white outline-none"
            />
          ))}
        </div>

        <button
          onClick={() => setCurrentScreen('home')}
          className="w-full py-4 bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-500 text-slate-950 font-extrabold rounded-2xl shadow-xl shadow-emerald-500/20 cursor-pointer"
        >
          Verify & Launch Dashboard
        </button>
      </div>

      <div className="text-center text-[11px] text-[#94A3B8]">Didn't receive code? <span className="text-blue-400 cursor-pointer">Resend (30s)</span></div>
    </div>
  );
};
