import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SignalDirection = 'LONG' | 'SHORT';

export type SignalLifecycleStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'TP1 HIT'
  | 'TP2 HIT'
  | 'SL HIT'
  | 'CLOSED';

export type SummaryBucket = 'PENDING' | 'ROI_10_PLUS' | 'LOSS';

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
export const TABLE_TRADES_PORTFOLIO = 'trades_portfolio';

export const DEFAULT_SUPABASE_URL = 'https://rrgomxbrtuxgzbqxkovz.supabase.co';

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
  String(import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL)
);

const rawPublishableKey = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
const rawLegacyAnonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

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

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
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
