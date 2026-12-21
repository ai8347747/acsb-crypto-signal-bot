-- ACSB Supabase (PostgreSQL) schema for signals_history
-- Run this once in your Supabase SQL Editor.

create table if not exists public.signals_history (
  id text primary key,
  symbol text not null,
  timeframe text not null default '15m',
  direction text not null check (direction in ('LONG', 'SHORT')),
  status text not null check (status in ('PENDING', 'ACTIVE', 'TP1 HIT', 'TP2 HIT', 'SL HIT', 'CLOSED')),
  date_key text not null, -- YYYY-MM-DD in Asia/Dhaka (UTC+6)
  entry_price double precision not null,
  sl_price double precision not null,
  tp1_price double precision,
  tp2_price double precision,
  tp3_price double precision,
  leverage double precision not null default 10,
  roi_pct double precision not null default 0,
  mae_pct double precision not null default 0,
  mfe_pct double precision not null default 0,
  score double precision not null default 0,
  archived boolean not null default false,
  raw_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_signals_history_date_key
  on public.signals_history (date_key);

create index if not exists idx_signals_history_symbol_created_at
  on public.signals_history (symbol, created_at desc);

create index if not exists idx_signals_history_archived
  on public.signals_history (archived);

create index if not exists idx_signals_history_status
  on public.signals_history (status);

-- Row Level Security: public read for dashboard (anon key); writes strictly via service_role (bot_worker.js)
alter table public.signals_history enable row level security;

drop policy if exists "signals_history_public_read" on public.signals_history;
create policy "signals_history_public_read"
  on public.signals_history
  for select
  to anon, authenticated
  using (true);

drop policy if exists "signals_history_service_role_all" on public.signals_history;
create policy "signals_history_service_role_all"
  on public.signals_history
  for all
  to service_role
  using (true)
  with check (true);

-- Enable Supabase Realtime change events on signals_history
alter table public.signals_history replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'signals_history'
  ) then
    alter publication supabase_realtime add table public.signals_history;
  end if;
end $$;
