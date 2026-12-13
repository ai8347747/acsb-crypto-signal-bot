import React, { useState } from 'react';
import {
  Bot,
  Mail,
  Lock,
  ArrowRight,
  ShieldCheck,
  User,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff
} from 'lucide-react';
import { ScreenType } from '../types';
import { useAuth } from '../context/AuthContext';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const LoginScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  const { loginWithEmail, loginWithGoogle, enterGuestMode } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!email.trim() || !password) {
      setErrorMsg('Please enter both your email address and password.');
      return;
    }
    setLoading(true);
    try {
      await loginWithEmail(email, password, remember);
      setCurrentScreen('home');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to log in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setGoogleLoading(true);
    try {
      await loginWithGoogle();
      setCurrentScreen('home');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleSkip = () => {
    enterGuestMode();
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
          type="button"
          onClick={handleSkip}
          className="text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3 py-1.5 rounded-xl border border-slate-800 cursor-pointer"
        >
          Skip to App
        </button>
      </div>

      <div className="z-10 max-w-sm w-full mx-auto my-auto py-6">
        <div className="mb-6">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-blue-600 to-emerald-400 flex items-center justify-center mb-4 shadow-lg shadow-blue-500/20">
            <Bot className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold mb-1">Welcome Back</h1>
          <p className="text-[#94A3B8] text-sm">Sign in to access AI trading signals and live scanner.</p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mb-4 p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/40 text-rose-300 text-xs flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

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
                autoComplete="email"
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
                className="text-xs text-blue-400 hover:underline cursor-pointer"
              >
                Forgot Password?
              </button>
            </div>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-11 text-sm text-white outline-none transition-all"
                placeholder="Enter your password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-white cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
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
            disabled={loading || googleLoading}
            className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 disabled:opacity-60 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 transition-all mt-2 cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Signing In...</span>
              </>
            ) : (
              <>
                <span>Login to ACSB</span>
                <ArrowRight className="w-5 h-5" />
              </>
            )}
          </button>
        </form>

        <div className="relative my-6 text-center">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-800" />
          </div>
          <span className="relative bg-[#0B1120] px-4 text-xs text-[#94A3B8]">Or continue with</span>
        </div>

        <button
          type="button"
          onClick={handleGoogleLogin}
          disabled={loading || googleLoading}
          className="w-full py-3.5 bg-[#111827] border border-slate-800 hover:bg-slate-800 disabled:opacity-60 text-white font-medium rounded-2xl text-sm flex items-center justify-center gap-3 transition-all cursor-pointer"
        >
          {googleLoading ? (
            <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
          ) : (
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z" />
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.19v3.15C3.18 21.32 7.22 24 12 24z" />
              <path fill="#FBBC05" d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.19C.43 8.1 0 9.99 0 12s.43 3.9 1.19 5.42l4.09-3.15z" />
              <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.22 0 3.18 2.68 1.19 6.58l4.09 3.15c.95-2.83 3.6-4.98 6.72-4.98z" />
            </svg>
          )}
          <span>{googleLoading ? 'Connecting to Google...' : 'Continue with Google'}</span>
        </button>

        <p className="text-center text-xs text-[#94A3B8] mt-6">
          Don't have an account?{' '}
          <button
            type="button"
            onClick={() => setCurrentScreen('register')}
            className="text-blue-400 font-semibold hover:underline cursor-pointer"
          >
            Register Now
          </button>
        </p>

        <div className="mt-5">
          <PWAInstallButton variant="button" />
        </div>
      </div>

      <div className="z-10 text-center text-[11px] text-[#94A3B8]">
        AMTOLA CRYPTO SIGNAL BOT • SECURE PROTOCOL v4.2
      </div>
    </div>
  );
};

export const RegisterScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  const { registerWithEmail, loginWithGoogle } = useAuth();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!username.trim()) {
      setErrorMsg('Please enter a display name or username.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('Password must be at least 6 characters long.');
      return;
    }
    setLoading(true);
    try {
      await registerWithEmail(username, email, password);
      setCurrentScreen('home');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Registration failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignup = async () => {
    setErrorMsg(null);
    setGoogleLoading(true);
    try {
      await loginWithGoogle();
      setCurrentScreen('home');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setGoogleLoading(false);
    }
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
          type="button"
          onClick={() => setCurrentScreen('login')}
          className="text-xs text-blue-400 font-medium cursor-pointer"
        >
          Sign In
        </button>
      </div>

      <div className="z-10 max-w-sm w-full mx-auto my-auto py-6">
        <div className="mb-6">
          <h1 className="text-2xl font-bold mb-1">Create Account</h1>
          <p className="text-[#94A3B8] text-sm">Join traders receiving real-time crypto trading signals.</p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mb-4 p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/40 text-rose-300 text-xs flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleRegister} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Display Name / Username</label>
            <div className="relative">
              <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                autoComplete="name"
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
                autoComplete="email"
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
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                autoComplete="new-password"
                className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-11 text-sm text-white outline-none"
                placeholder="At least 6 characters"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-white cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || googleLoading}
            className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 disabled:opacity-60 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 transition-all mt-4 cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Creating Account...</span>
              </>
            ) : (
              <>
                <span>Register Now</span>
                <ArrowRight className="w-5 h-5" />
              </>
            )}
          </button>
        </form>

        <div className="relative my-5 text-center">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-800" />
          </div>
          <span className="relative bg-[#0B1120] px-4 text-xs text-[#94A3B8]">Or continue with</span>
        </div>

        <button
          type="button"
          onClick={handleGoogleSignup}
          disabled={loading || googleLoading}
          className="w-full py-3.5 bg-[#111827] border border-slate-800 hover:bg-slate-800 disabled:opacity-60 text-white font-medium rounded-2xl text-sm flex items-center justify-center gap-3 transition-all cursor-pointer"
        >
          {googleLoading ? (
            <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
          ) : (
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z" />
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.19v3.15C3.18 21.32 7.22 24 12 24z" />
              <path fill="#FBBC05" d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.19C.43 8.1 0 9.99 0 12s.43 3.9 1.19 5.42l4.09-3.15z" />
              <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.22 0 3.18 2.68 1.19 6.58l4.09 3.15c.95-2.83 3.6-4.98 6.72-4.98z" />
            </svg>
          )}
          <span>{googleLoading ? 'Connecting to Google...' : 'Continue with Google'}</span>
        </button>

        <p className="text-center text-xs text-[#94A3B8] mt-6">
          Already have an account?{' '}
          <button
            type="button"
            onClick={() => setCurrentScreen('login')}
            className="text-blue-400 font-semibold hover:underline cursor-pointer"
          >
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
  const { sendResetEmail } = useAuth();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!email.trim()) {
      setErrorMsg('Please enter your registered email address.');
      return;
    }
    setLoading(true);
    try {
      await sendResetEmail(email);
      setSent(true);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send password reset email.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col justify-between p-6">
      <div className="pt-6">
        <button
          type="button"
          onClick={() => setCurrentScreen('login')}
          className="text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3 py-1.5 rounded-xl border border-slate-800 cursor-pointer"
        >
          ← Back to Login
        </button>
      </div>

      <div className="max-w-sm w-full mx-auto my-auto py-6">
        <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center mb-4">
          <KeyRound className="w-6 h-6 text-blue-400" />
        </div>
        <h1 className="text-2xl font-bold mb-1">Reset Password</h1>
        <p className="text-[#94A3B8] text-sm mb-6">
          Enter your registered email and we'll send a Firebase password reset link.
        </p>

        {errorMsg && (
          <div
            role="alert"
            className="mb-4 p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/40 text-rose-300 text-xs flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {sent ? (
          <div className="bg-emerald-500/10 border border-emerald-500/30 p-5 rounded-2xl text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto mb-2" />
            <h3 className="font-bold text-emerald-400 mb-1">Reset Link Sent!</h3>
            <p className="text-xs text-[#94A3B8]">
              Check <span className="text-white font-semibold">{email}</span> (including spam) for the link to reset your password.
            </p>
            <button
              type="button"
              onClick={() => setCurrentScreen('login')}
              className="mt-4 w-full py-3 bg-[#111827] border border-slate-800 text-white rounded-xl text-xs font-semibold cursor-pointer"
            >
              Return to Login
            </button>
          </div>
        ) : (
          <form onSubmit={handleReset} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">Email Address</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#94A3B8]" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full bg-[#111827] border border-slate-800 focus:border-blue-500 rounded-2xl py-3.5 pl-11 pr-4 text-sm text-white outline-none"
                  placeholder="name@example.com"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-500 disabled:opacity-60 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Sending Reset Email...</span>
                </>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>
          </form>
        )}
      </div>

      <div className="text-center text-[11px] text-[#94A3B8]">AMTOLA CRYPTO SIGNAL BOT</div>
    </div>
  );
};

export const OtpVerificationScreen: React.FC<AuthProps> = ({ setCurrentScreen }) => {
  return (
    <div className="min-h-screen bg-[#0B1120] text-white flex flex-col justify-between p-6">
      <div className="pt-6">
        <button
          type="button"
          onClick={() => setCurrentScreen('login')}
          className="text-xs text-[#94A3B8] hover:text-white bg-[#111827] px-3 py-1.5 rounded-xl border border-slate-800 cursor-pointer"
        >
          ← Back
        </button>
      </div>

      <div className="max-w-sm w-full mx-auto my-auto py-6 text-center">
        <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center mx-auto mb-4">
          <ShieldCheck className="w-6 h-6 text-emerald-400" />
        </div>
        <h1 className="text-2xl font-bold mb-1">Account Ready</h1>
        <p className="text-[#94A3B8] text-sm mb-8">Your Firebase account session is verified and active.</p>

        <button
          type="button"
          onClick={() => setCurrentScreen('home')}
          className="w-full py-4 bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-500 text-slate-950 font-extrabold rounded-2xl shadow-xl shadow-emerald-500/20 cursor-pointer"
        >
          Launch Dashboard
        </button>
      </div>

      <div className="text-center text-[11px] text-[#94A3B8]">AMTOLA CRYPTO SIGNAL BOT</div>
    </div>
  );
};
