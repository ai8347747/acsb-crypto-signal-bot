-- ACSB Supabase (PostgreSQL) migration: Locked-Milestone Policy for Today's Portfolio Summary
-- Run this in your Supabase SQL Editor (idempotent / safe to re-run).

create table if not exists public.trades_portfolio (
  id text primary key,
  symbol text not null,
  timeframe text not null default '15m',
  direction text not null check (direction in ('LONG', 'SHORT')),
  status text not null check (status in ('PENDING', 'ACTIVE', 'TP1 HIT', 'TP2 HIT', 'SL HIT', 'CLOSED')),
  date_key text not null, -- YYYY-MM-DD in Asia/Dhaka (UTC+6)
  entry_price double precision not null,
  sl_price double precision not null,
  leverage double precision not null default 10,
  roi_pct double precision not null default 0,
  mae_pct double precision not null default 0,
  mfe_pct double precision not null default 0,
  hit_10_pct_roi boolean not null default false,
  hit_10_pct_at timestamptz,
  sl_hit_before_10 boolean not null default false,
  summary_bucket text not null default 'PENDING' check (summary_bucket in ('PENDING', 'ROI_10_PLUS', 'LOSS')),
  archived boolean not null default false,
  raw_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ensure columns exist if trades_portfolio or signals_history were created earlier
alter table public.trades_portfolio
  add column if not exists hit_10_pct_roi boolean not null default false,
  add column if not exists hit_10_pct_at timestamptz,
  add column if not exists sl_hit_before_10 boolean not null default false,
  add column if not exists leverage double precision not null default 10,
  add column if not exists summary_bucket text not null default 'PENDING';

alter table public.signals_history
  add column if not exists hit_10_pct_roi boolean not null default false,
  add column if not exists hit_10_pct_at timestamptz,
  add column if not exists sl_hit_before_10 boolean not null default false,
  add column if not exists summary_bucket text not null default 'PENDING';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'trades_portfolio_summary_bucket_check'
  ) then
    alter table public.trades_portfolio
      add constraint trades_portfolio_summary_bucket_check
      check (summary_bucket in ('PENDING', 'ROI_10_PLUS', 'LOSS'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'signals_history_summary_bucket_check'
  ) then
    alter table public.signals_history
      add constraint signals_history_summary_bucket_check
      check (summary_bucket in ('PENDING', 'ROI_10_PLUS', 'LOSS'));
  end if;
end $$;

-- Enforce sticky immutability at DB level:
-- Once hit_10_pct_roi = true (summary_bucket = 'ROI_10_PLUS'), an SL update can NEVER overwrite it.
create or replace function public.enforce_sticky_10_pct_roi_lock()
returns trigger
language plpgsql
as $$
begin
  if old.hit_10_pct_roi = true or old.summary_bucket = 'ROI_10_PLUS' then
    new.hit_10_pct_roi := true;
    new.hit_10_pct_at := coalesce(old.hit_10_pct_at, new.hit_10_pct_at, now());
    new.sl_hit_before_10 := false;
    new.summary_bucket := 'ROI_10_PLUS';
  elsif new.hit_10_pct_roi = true or new.roi_pct >= 10 or new.mfe_pct >= 10 then
    new.hit_10_pct_roi := true;
    new.hit_10_pct_at := coalesce(new.hit_10_pct_at, now());
    new.sl_hit_before_10 := false;
    new.summary_bucket := 'ROI_10_PLUS';
  elsif new.sl_hit_before_10 = true then
    new.hit_10_pct_roi := false;
    new.summary_bucket := 'LOSS';
  else
    new.summary_bucket := coalesce(new.summary_bucket, 'PENDING');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_trades_portfolio_sticky_10 on public.trades_portfolio;
create trigger trg_trades_portfolio_sticky_10
  before update on public.trades_portfolio
  for each row
  execute function public.enforce_sticky_10_pct_roi_lock();

drop trigger if exists trg_signals_history_sticky_10 on public.signals_history;
create trigger trg_signals_history_sticky_10
  before update on public.signals_history
  for each row
  execute function public.enforce_sticky_10_pct_roi_lock();

create index if not exists idx_trades_portfolio_date_key
  on public.trades_portfolio (date_key);

create index if not exists idx_trades_portfolio_summary_bucket
  on public.trades_portfolio (date_key, summary_bucket);

create index if not exists idx_trades_portfolio_symbol
  on public.trades_portfolio (symbol, created_at desc);

-- Backfill existing signals_history rows safely under the Locked-Milestone Policy
update public.signals_history
set
  hit_10_pct_roi = true,
  hit_10_pct_at = coalesce(hit_10_pct_at, updated_at, created_at),
  sl_hit_before_10 = false,
  summary_bucket = 'ROI_10_PLUS'
where hit_10_pct_roi = false
  and (
    mfe_pct >= 10
    or roi_pct >= 10
    or status in ('TP1 HIT', 'TP2 HIT')
    or coalesce((raw_data->>'tp1_hit')::boolean, false) = true
  );

update public.signals_history
set
  sl_hit_before_10 = true,
  summary_bucket = 'LOSS'
where hit_10_pct_roi = false
  and (
    status = 'SL HIT'
    or coalesce((raw_data->>'sl_hit')::boolean, false) = true
  );

-- Seed trades_portfolio from signals_history so both tables start in sync
insert into public.trades_portfolio (
  id, symbol, timeframe, direction, status, date_key,
  entry_price, sl_price, leverage, roi_pct, mae_pct, mfe_pct,
  hit_10_pct_roi, hit_10_pct_at, sl_hit_before_10, summary_bucket,
  archived, raw_data, created_at, updated_at
)
select
  id, symbol, timeframe, direction, status, date_key,
  entry_price, sl_price, leverage, roi_pct, mae_pct, mfe_pct,
  hit_10_pct_roi, hit_10_pct_at, sl_hit_before_10, summary_bucket,
  archived, raw_data, created_at, updated_at
from public.signals_history
on conflict (id) do update set
  status = excluded.status,
  roi_pct = excluded.roi_pct,
  mae_pct = excluded.mae_pct,
  mfe_pct = excluded.mfe_pct,
  archived = excluded.archived,
  raw_data = excluded.raw_data,
  updated_at = excluded.updated_at;

-- Row Level Security: public read for dashboard; writes strictly via service_role
alter table public.trades_portfolio enable row level security;

drop policy if exists "trades_portfolio_public_read" on public.trades_portfolio;
create policy "trades_portfolio_public_read"
  on public.trades_portfolio
  for select
  to anon, authenticated
  using (true);

drop policy if exists "trades_portfolio_service_role_all" on public.trades_portfolio;
create policy "trades_portfolio_service_role_all"
  on public.trades_portfolio
  for all
  to service_role
  using (true)
  with check (true);

alter table public.trades_portfolio replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'trades_portfolio'
  ) then
    alter publication supabase_realtime add table public.trades_portfolio;
  end if;
end $$;
