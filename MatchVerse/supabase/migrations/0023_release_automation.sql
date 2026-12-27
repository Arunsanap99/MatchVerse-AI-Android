-- Additive, idempotent migration for automated APK release activation,
-- device version tracking, and per-release push notification deduplication.
begin;

alter table public.mv_releases
  add column if not exists size_bytes bigint check (size_bytes is null or size_bytes > 0),
  add column if not exists runtime_version text,
  add column if not exists activated_at timestamptz,
  add column if not exists notified_at timestamptz;

alter table public.user_devices
  add column if not exists app_version_code integer check (app_version_code is null or app_version_code > 0),
  add column if not exists runtime_version text,
  add column if not exists last_seen_at timestamptz not null default now();

create table if not exists public.mv_release_push_log (
  release_code integer not null references public.mv_releases(code) on delete cascade,
  device_id uuid not null references public.user_devices(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  status text not null check (status in ('queued', 'sent', 'unregistered', 'failed', 'skipped')),
  ticket text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (release_code, device_id)
);

alter table public.mv_release_push_log enable row level security;
revoke all on public.mv_release_push_log from public, anon, authenticated;
grant select, insert, update on public.mv_release_push_log to service_role;

create index if not exists mv_releases_active_code on public.mv_releases(code desc) where enabled = true;
create index if not exists user_devices_android_active on public.user_devices(app_version_code) where enabled = true and platform = 'android';

commit;
