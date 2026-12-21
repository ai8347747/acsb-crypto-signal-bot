import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SignalDirection = 'LONG' | 'SHORT';

export type SignalLifecycleStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'TP1 HIT'
  | 'TP2 HIT'
  | 'SL HIT'
  | 'CLOSED';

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
  raw_data: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export const TABLE_SIGNALS_HISTORY = 'signals_history';

export const supabaseUrl = String(import.meta.env.VITE_SUPABASE_URL || '').trim();
export const supabaseAnonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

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
