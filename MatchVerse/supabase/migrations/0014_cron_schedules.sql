-- MatchVerse: Centralized Production Cron Scheduler & Execution History
-- Non-destructive and idempotent.

create table if not exists public.cron_schedules (
  id text primary key check (id ~ '^[a-z0-9_]+$'),
  name text not null,
  description text not null default '',
  enabled boolean not null default true,
  schedule_kind text not null check (schedule_kind in ('daily_ist', 'interval')),
  hour_ist integer check (hour_ist is null or (hour_ist between 0 and 23)),
  minute_ist integer check (minute_ist is null or (minute_ist between 0 and 59)),
  interval_minutes integer check (interval_minutes is null or (interval_minutes between 15 and 10080)),
  next_run_at timestamptz not null default now(),
  last_run_at timestamptz,
  last_finished_at timestamptz,
  last_status text not null default 'idle' check (last_status in ('idle', 'running', 'completed', 'partial', 'failed', 'skipped')),
  last_summary text,
  last_error text,
  lock_owner text,
  lease_until timestamptz,
  revision integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cron_executions (
  id uuid primary key default gen_random_uuid(),
  schedule_id text not null references public.cron_schedules(id) on delete cascade,
  trigger_type text not null check (trigger_type in ('scheduled', 'manual')),
  status text not null check (status in ('running', 'completed', 'partial', 'failed', 'skipped')),
  worker_id text not null,
  jobs_processed integer not null default 0 check (jobs_processed >= 0),
  jobs_inserted integer not null default 0 check (jobs_inserted >= 0),
  jobs_updated integer not null default 0 check (jobs_updated >= 0),
  jobs_expired integer not null default 0 check (jobs_expired >= 0),
  error_count integer not null default 0 check (error_count >= 0),
  summary text,
  error_message text,
  meta jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists idx_cron_executions_schedule_started
  on public.cron_executions (schedule_id, started_at desc);
create index if not exists idx_cron_executions_started
  on public.cron_executions (started_at desc);

alter table public.cron_schedules enable row level security;
alter table public.cron_executions enable row level security;

revoke all on public.cron_schedules, public.cron_executions from public, anon, authenticated;
grant select, insert, update on public.cron_schedules, public.cron_executions to service_role;

-- Seed the 4 centralized production schedules (times in IST = UTC+05:30)
insert into public.cron_schedules (
  id, name, description, enabled, schedule_kind, hour_ist, minute_ist, interval_minutes, next_run_at
) values
  (
    'hiredoor_incremental',
    'HireDoor Incremental Scrape',
    'Daily incremental Tech + Non-Tech HireDoor scrape at 6:00 AM IST.',
    true, 'daily_ist', 6, 0, null,
    ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '6 hours') at time zone 'Asia/Kolkata')
      + case when (now() at time zone 'Asia/Kolkata') >= (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '6 hours')
             then interval '1 day' else interval '0 days' end
  ),
  (
    'all_sources_scan',
    'All Enabled Sources Scan',
    'Daily scan of all other enabled, authorized job sources at 7:00 AM IST.',
    true, 'daily_ist', 7, 0, null,
    ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '7 hours') at time zone 'Asia/Kolkata')
      + case when (now() at time zone 'Asia/Kolkata') >= (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '7 hours')
             then interval '1 day' else interval '0 days' end
  ),
  (
    'expiry_verification',
    'Expiry & Link Verification',
    'Daily expiry sweep and published job revalidation at 11:00 PM IST.',
    true, 'daily_ist', 23, 0, null,
    ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '23 hours') at time zone 'Asia/Kolkata')
      + case when (now() at time zone 'Asia/Kolkata') >= (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '23 hours')
             then interval '1 day' else interval '0 days' end
  ),
  (
    'retry_failed_scans',
    'Retry Failed Scans',
    'Retries transient failed job source scans every 3 hours.',
    true, 'interval', null, null, 180,
    now() + interval '3 hours'
  )
on conflict (id) do nothing;
