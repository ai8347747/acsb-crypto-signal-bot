-- DeltaRiver / ACSB Complete Trade Forensics & Full Indicator Audit Schema
-- Additive, non-destructive migration (preserves signals_history & trades_portfolio).
-- Safe to run multiple times in Supabase SQL Editor.

-- 1. Complete Indicator Inventory Registry (Phase 1)
create table if not exists public.indicator_registry (
  id text primary key,
  name text not null,
  category text not null check (
    category in (
      'Trend',
      'Momentum',
      'Volume',
      'Order Flow',
      'Market Structure',
      'Volatility',
      'Support and Resistance',
      'Liquidity',
      'Statistical',
      'Regime Detection',
      'Custom Proprietary',
      'AI-Derived'
    )
  ),
  source_file text not null,
  source_function text not null,
  formula text not null,
  parameters jsonb not null default '{}'::jsonb,
  timeframe text not null default '15m',
  execution_status text not null check (
    execution_status in (
      'ACTIVE_DECISION',
      'CALCULATED_UNUSED',
      'SHADOW_ONLY',
      'ANALYTICS_ONLY',
      'DISABLED',
      'MISSING_DATA'
    )
  ),
  entry_influence text not null,
  exit_influence text not null,
  strategy_weight double precision not null default 0,
  requires_external_feed boolean not null default false,
  updated_at timestamptz not null default now()
);

-- 2. Trade Forensics Master Investigation Records (Phases 2, 5, 6, 8)
create table if not exists public.trade_forensics (
  trade_id text primary key,
  symbol text not null,
  pair text not null,
  timeframe text not null default '15m',
  direction text not null check (direction in ('LONG', 'SHORT')),
  outcome text not null check (outcome in ('WIN', 'LOSS', 'BE', 'OPEN', 'INCOMPLETE')),
  source_system text not null default 'UNKNOWN',
  entry_time timestamptz not null,
  exit_time timestamptz,
  entry_price double precision not null,
  exit_price double precision,
  sl_price double precision not null,
  tp1_price double precision,
  leverage double precision not null default 5,
  net_roi_pct double precision not null default 0,
  gross_roi_pct double precision not null default 0,
  fee_roi_pct double precision not null default 0,
  mfe_pct double precision not null default 0,
  mae_pct double precision not null default 0,
  initial_risk_pct double precision not null default 0,
  realized_r_multiple double precision,
  atr_pct_at_entry double precision,
  atr_to_sl_ratio double precision,
  hold_duration_ms bigint,
  time_to_mfe_ms bigint,
  time_to_sl_ms bigint,
  btc_corr_before double precision,
  btc_corr_during double precision,
  btc_shock_pct double precision,
  volatility_expansion_ratio double precision,
  primary_root_cause text not null,
  secondary_root_causes jsonb not null default '[]'::jsonb,
  recorded_parity_summary jsonb not null default '{}'::jsonb,
  data_quality jsonb not null default '{}'::jsonb,
  report_sections jsonb not null default '{}'::jsonb,
  audited_at timestamptz not null default now()
);

-- 3. 10-Timestamp Zero-Look-Ahead Indicator Snapshots (Phase 3)
create table if not exists public.trade_indicator_snapshots (
  id bigserial primary key,
  trade_id text not null references public.trade_forensics(trade_id) on delete cascade,
  checkpoint text not null check (
    checkpoint in (
      '-60m',
      '-30m',
      '-15m',
      'before_entry',
      'entry',
      '+15m',
      '+30m',
      '+60m',
      'before_exit',
      'exit'
    )
  ),
  checkpoint_time timestamptz not null,
  snapshot_mode text not null check (snapshot_mode in ('RECORDED', 'RECONSTRUCTED', 'MIXED')),
  candle_count_used integer not null default 0,
  close_price double precision,
  classic_score double precision,
  quant65_master_score double precision,
  regime text,
  indicator_values jsonb not null default '{}'::jsonb,
  missing_feeds jsonb not null default '[]'::jsonb,
  unique (trade_id, checkpoint)
);

-- 4. AI Agent Forensics Decisions (Phase 7)
create table if not exists public.trade_agent_decisions (
  id bigserial primary key,
  trade_id text not null references public.trade_forensics(trade_id) on delete cascade,
  agent_id text not null,
  agent_name text not null,
  decision_source text not null check (decision_source in ('RECORDED', 'RECONSTRUCTED')),
  verdict text not null,
  confidence double precision,
  reason text not null,
  supporting_factors jsonb not null default '[]'::jsonb,
  opposing_factors jsonb not null default '[]'::jsonb,
  unique (trade_id, agent_id, decision_source)
);

-- 5. Historical Market & BTC Context Snapshots (Phase 4)
create table if not exists public.trade_market_snapshots (
  id bigserial primary key,
  trade_id text not null references public.trade_forensics(trade_id) on delete cascade,
  timeframe text not null,
  window_start timestamptz not null,
  window_end timestamptz not null,
  feed_source text not null,
  candle_count integer not null default 0,
  btc_candle_count integer not null default 0,
  funding_rate_pct double precision,
  oi_change_pct double precision,
  top_long_short_ratio double precision,
  unavailable_feeds jsonb not null default '[]'::jsonb,
  unique (trade_id, timeframe)
);

-- 6. Root Cause Taxonomy Attribution (Phase 8 & 9)
create table if not exists public.trade_root_causes (
  id bigserial primary key,
  trade_id text not null references public.trade_forensics(trade_id) on delete cascade,
  root_cause_code text not null,
  is_primary boolean not null default false,
  severity double precision not null default 0,
  evidence text not null,
  unique (trade_id, root_cause_code)
);

-- 7. Per-Indicator Win/Loss Performance Rollup (Phase 9 & 10)
create table if not exists public.indicator_performance (
  indicator_id text primary key,
  indicator_name text not null,
  category text not null,
  sample_size integer not null default 0,
  bullish_trades integer not null default 0,
  bullish_wins integer not null default 0,
  bullish_win_rate_pct double precision,
  bearish_trades integer not null default 0,
  bearish_wins integer not null default 0,
  bearish_win_rate_pct double precision,
  neutral_trades integer not null default 0,
  neutral_wins integer not null default 0,
  neutral_win_rate_pct double precision,
  avg_net_roi_pct double precision,
  updated_at timestamptz not null default now()
);

-- 8. Trade Lifecycle & Execution Events Timeline (Phase 2 & 10 Replay)
create table if not exists public.trade_execution_events (
  id bigserial primary key,
  trade_id text not null references public.trade_forensics(trade_id) on delete cascade,
  event_time timestamptz not null,
  event_type text not null,
  price double precision,
  roi_pct double precision,
  source text not null default 'SUPABASE_OR_LOCAL',
  details jsonb not null default '{}'::jsonb
);

-- Performance Indexes
create index if not exists idx_trade_forensics_symbol_entry
  on public.trade_forensics (symbol, entry_time desc);
create index if not exists idx_trade_forensics_outcome_root
  on public.trade_forensics (outcome, primary_root_cause);
create index if not exists idx_trade_indicator_snapshots_trade_cp
  on public.trade_indicator_snapshots (trade_id, checkpoint);
create index if not exists idx_trade_root_causes_code
  on public.trade_root_causes (root_cause_code, is_primary);
create index if not exists idx_trade_execution_events_trade_time
  on public.trade_execution_events (trade_id, event_time asc);

-- Row Level Security: public read for UI dashboard; writes strictly via service_role
alter table public.indicator_registry enable row level security;
alter table public.trade_forensics enable row level security;
alter table public.trade_indicator_snapshots enable row level security;
alter table public.trade_agent_decisions enable row level security;
alter table public.trade_market_snapshots enable row level security;
alter table public.trade_root_causes enable row level security;
alter table public.indicator_performance enable row level security;
alter table public.trade_execution_events enable row level security;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'indicator_registry',
    'trade_forensics',
    'trade_indicator_snapshots',
    'trade_agent_decisions',
    'trade_market_snapshots',
    'trade_root_causes',
    'indicator_performance',
    'trade_execution_events'
  ]
  loop
    execute format('drop policy if exists "%s_public_read" on public.%I', tbl, tbl);
    execute format('create policy "%s_public_read" on public.%I for select to anon, authenticated using (true)', tbl, tbl);
    execute format('drop policy if exists "%s_service_role_all" on public.%I', tbl, tbl);
    execute format('create policy "%s_service_role_all" on public.%I for all to service_role using (true) with check (true)', tbl, tbl);
  end loop;
end $$;
