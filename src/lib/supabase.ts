import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SignalDirection = 'LONG' | 'SHORT';

export type SignalLifecycleStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'TP1 HIT'
  | 'TP2 HIT'
  | 'SL HIT'
  | 'CLOSED';

export type SummaryBucket = 'PENDING' | 'ROI_10_PLUS' | 'ROI_5_PLUS' | 'BE_LOCK' | 'LOSS' | 'SL_5_NET' | 'SL_8_NET';

export interface SignalsHistoryRow {
  id: string;
  symbol: string;
  timeframe: string;
  direction: SignalDirection;
  status: SignalLifecycleStatus;
  date_key: string;
  entry_price: number;
  sl_price: number;
  tp1_price: number | null;
  tp2_price: number | null;
  tp3_price: number | null;
  leverage: number;
  roi_pct: number;
  mae_pct: number;
  mfe_pct: number;
  score: number;
  archived: boolean;
  hit_10_pct_roi?: boolean;
  hit_10_pct_at?: string | null;
  sl_hit_before_10?: boolean;
  summary_bucket?: SummaryBucket;
  raw_data: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface TradesPortfolioRow {
  id: string;
  symbol: string;
  timeframe: string;
  direction: SignalDirection;
  status: SignalLifecycleStatus;
  date_key: string;
  entry_price: number;
  sl_price: number;
  leverage: number;
  roi_pct: number;
  mae_pct: number;
  mfe_pct: number;
  hit_10_pct_roi: boolean;
  hit_10_pct_at: string | null;
  sl_hit_before_10: boolean;
  summary_bucket: SummaryBucket;
  archived: boolean;
  raw_data: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export const TABLE_SIGNALS_HISTORY = 'signals_history';
export const TABLE_TRADES_PORTFOLIO = 'signals_history';
export const SIGNALS_HISTORY_SELECT_COLUMNS =
  'id,symbol,timeframe,direction,status,date_key,entry_price,sl_price,tp1_price,tp2_price,tp3_price,leverage,roi_pct,mae_pct,mfe_pct,score,archived,raw_data,created_at,updated_at';

export const DEFAULT_SUPABASE_URL = 'https://rrgomxbrtuxgzbqxkovz.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_vkP9p4aEs7a0NXEPz0u91A_eqvK7LYL';

function readEnvVar(name: string): string {
  const viteEnv = (typeof import.meta !== 'undefined' && import.meta.env) as
    | Record<string, unknown>
    | undefined;
  const fromVite = viteEnv && viteEnv[name];
  if (typeof fromVite === 'string' && fromVite.trim()) return fromVite.trim();

  const nodeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const fromNode = nodeEnv?.[name];
  if (typeof fromNode === 'string' && fromNode.trim()) return fromNode.trim();

  return '';
}

function isServiceRoleOrSecretKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  // Detect legacy JWT service_role tokens without logging the key
  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const payloadJson = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
      const payload = JSON.parse(payloadJson) as { role?: string };
      if (String(payload?.role || '').toLowerCase() === 'service_role') {
        return true;
      }
    } catch {
      // Non-JWT key format (e.g., sb_publishable_...)
    }
  }
  return false;
}

function normalizeSupabaseUrl(raw: string): string {
  let trimmed = raw.trim();
  const mdMatch = trimmed.match(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i);
  if (mdMatch?.[1]) {
    trimmed = mdMatch[1];
  } else if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed.replace(/\/+$/, '');
}

export const supabaseUrl = normalizeSupabaseUrl(
  readEnvVar('VITE_SUPABASE_URL') || readEnvVar('SUPABASE_URL') || DEFAULT_SUPABASE_URL
);

const rawPublishableKey = readEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY');
const rawLegacyAnonKey =
  readEnvVar('VITE_SUPABASE_ANON_KEY') ||
  readEnvVar('SUPABASE_ANON_KEY') ||
  DEFAULT_SUPABASE_ANON_KEY;

const publishableKeyUnsafe = isServiceRoleOrSecretKey(rawPublishableKey);
const usingPublishableKey = Boolean(rawPublishableKey && !publishableKeyUnsafe);
const legacyAnonUnsafe = !usingPublishableKey && isServiceRoleOrSecretKey(rawLegacyAnonKey);

if ((publishableKeyUnsafe || legacyAnonUnsafe) && typeof console !== 'undefined') {
  console.error(
    '[Supabase] Blocked secret/service_role key on the frontend. Use your public Publishable key (sb_publishable_...) in VITE_SUPABASE_PUBLISHABLE_KEY.'
  );
}

export const supabaseAnonKey = usingPublishableKey
  ? rawPublishableKey
  : legacyAnonUnsafe
  ? ''
  : rawLegacyAnonKey;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
  supabaseAnonKey &&
  /^https?:\/\//i.test(supabaseUrl)
);

async function resilientSupabaseFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const isSafeRead = method === 'GET' || method === 'HEAD';
  const maxAttempts = isSafeRead ? 2 : 1;

  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const callerSignal = init?.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }
    const timer = globalThis.setTimeout(() => controller.abort(), 10_000);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } catch (err) {
      lastErr = err;
      const isCallerAborted = Boolean(callerSignal?.aborted);
      if (isCallerAborted || attempt + 1 >= maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => globalThis.setTimeout(resolve, 400));
    } finally {
      globalThis.clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }
  throw lastErr;
}

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      },
      global: {
        fetch: resilientSupabaseFetch
      },
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    })
  : null;

export function normalizeSignalDirection(value: unknown): SignalDirection | null {
  const s = String(value ?? '').toUpperCase().trim();
  if (s === 'LONG' || s === 'BUY') return 'LONG';
  if (s === 'SHORT' || s === 'SELL') return 'SHORT';
  return null;
}

export function normalizeSignalStatus(
  value: unknown,
  flags?: {
    slHit?: boolean;
    highestTpHit?: number;
    archived?: boolean;
    entryHit?: boolean;
  }
): SignalLifecycleStatus {
  if (flags?.slHit) return 'SL HIT';
  if (flags?.archived) return 'CLOSED';
  if ((flags?.highestTpHit ?? 0) >= 2) return 'TP2 HIT';
  if ((flags?.highestTpHit ?? 0) === 1) return 'TP1 HIT';

  const s = String(value ?? '').toUpperCase().trim();
  if (s === 'SL HIT' || s === 'SL_HIT' || s === 'STOPPED OUT') return 'SL HIT';
  if (s === 'CLOSED' || s === 'COMPLETED' || s === 'EXPIRED') return 'CLOSED';
  if (s.includes('TP2') || s.includes('TP3') || s.includes('TP4') || s.includes('TP5')) return 'TP2 HIT';
  if (s.includes('TP1')) return 'TP1 HIT';
  if (s === 'ACTIVE' || s === 'MONITORING' || flags?.entryHit) return 'ACTIVE';
  return 'PENDING';
}
