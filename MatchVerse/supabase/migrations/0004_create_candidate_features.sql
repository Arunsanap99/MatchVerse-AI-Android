-- MatchVerse Phase 4–8: Candidate Profiles, Resumes, Matching, Saved Jobs,
-- Applications, Simple Interviews, Notifications & Push Devices
-- Non-destructive and idempotent.
-- DO NOT run automatically — review and execute manually in Supabase SQL Editor after approval.

create table if not exists public.candidate_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  headline text,
  summary text,
  skills text[] not null default '{}'::text[],
  experience_years numeric(4,1) not null default 0 check (experience_years >= 0),
  education jsonb not null default '[]'::jsonb,
  experience jsonb not null default '[]'::jsonb,
  projects jsonb not null default '[]'::jsonb,
  location text,
  updated_at timestamptz not null default now()
);

create table if not exists public.candidate_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  target_roles text[] not null default '{}'::text[],
  preferred_locations text[] not null default '{}'::text[],
  remote_only boolean not null default false,
  min_salary numeric check (min_salary is null or min_salary >= 0),
  employment_types text[] not null default '{}'::text[],
  job_alerts_enabled boolean not null default true,
  interview_reminders_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_name text not null,
  storage_path text not null,
  mime_type text,
  size_bytes integer check (size_bytes is null or size_bytes >= 0),
  parsed_text text,
  parsed_data jsonb not null default '{}'::jsonb,
  is_primary boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists idx_resumes_user_id on public.resumes (user_id, created_at desc);

create table if not exists public.saved_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, job_id)
);
create index if not exists idx_saved_jobs_user_id on public.saved_jobs (user_id, created_at desc);

create table if not exists public.job_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  status text not null default 'saved' check (status in ('saved', 'applied', 'screening', 'interview', 'offer', 'rejected', 'withdrawn')),
  notes text,
  applied_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, job_id)
);
create index if not exists idx_job_applications_user_id on public.job_applications (user_id, updated_at desc);

create table if not exists public.interviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid references public.job_applications(id) on delete set null,
  company_name text not null,
  role_title text not null,
  round_name text,
  scheduled_at timestamptz not null,
  meeting_url text check (meeting_url is null or meeting_url ~* '^https?://'),
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'cancelled', 'rescheduled')),
  notes text,
  reminder_sent boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_interviews_user_scheduled on public.interviews (user_id, scheduled_at asc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text,
  kind text not null default 'system' check (kind in ('job_match', 'interview', 'application', 'system')),
  job_id uuid references public.jobs(id) on delete set null,
  read boolean not null default false,
  dedup_key text unique,
  created_at timestamptz not null default now()
);
create index if not exists idx_notifications_user_created on public.notifications (user_id, created_at desc);

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('android', 'ios', 'web')),
  push_token text not null unique,
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
create index if not exists idx_user_devices_user_id on public.user_devices (user_id);

-- Strict least-privilege grants & RLS
do $$
declare
  t text;
begin
  foreach t in array array[
    'candidate_profiles', 'candidate_preferences', 'resumes',
    'saved_jobs', 'job_applications', 'interviews',
    'notifications', 'user_devices'
  ] loop
    execute format('revoke all on table public.%I from anon, authenticated;', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated;', t);
    execute format('grant all on table public.%I to service_role;', t);
    execute format('alter table public.%I enable row level security;', t);
    execute format('drop policy if exists "%s_own_all" on public.%I;', t, t);
    execute format(
      'create policy "%s_own_all" on public.%I for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);',
      t, t
    );
  end loop;
end $$;

-- Private resumes Storage bucket (5 MB limit, PDF/DOCX/TXT only) with per-user folder RLS
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'resumes',
  'resumes',
  false,
  5242880,
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain'
  ]
)
on conflict (id) do nothing;

drop policy if exists "resumes_storage_select_own" on storage.objects;
create policy "resumes_storage_select_own"
  on storage.objects for select to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "resumes_storage_insert_own" on storage.objects;
create policy "resumes_storage_insert_own"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'resumes' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "resumes_storage_delete_own" on storage.objects;
create policy "resumes_storage_delete_own"
  on storage.objects for delete to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Enable Supabase Realtime for notifications & job_applications (idempotent)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'job_applications'
  ) then
    alter publication supabase_realtime add table public.job_applications;
  end if;
end $$;
