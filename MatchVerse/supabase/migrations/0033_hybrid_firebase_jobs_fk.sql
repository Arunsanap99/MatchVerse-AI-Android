-- Migration 0033: Allow Firebase-only jobs in saved_jobs and job_applications
-- Preserves all existing Supabase jobs, companies, Auth, billing, and historical user records.
-- Does NOT delete or alter any existing rows.

do $$
begin
  -- Drop strict FK from saved_jobs.job_id -> public.jobs(id) so Firebase-only job UUIDs can be saved.
  if exists (
    select 1 from information_schema.table_constraints
    where table_schema = 'public' and table_name = 'saved_jobs' and constraint_type = 'FOREIGN KEY'
      and constraint_name = 'saved_jobs_job_id_fkey'
  ) then
    alter table public.saved_jobs drop constraint saved_jobs_job_id_fkey;
  end if;

  -- Drop strict FK from job_applications.job_id -> public.jobs(id) so Firebase-only job UUIDs can be tracked.
  if exists (
    select 1 from information_schema.table_constraints
    where table_schema = 'public' and table_name = 'job_applications' and constraint_type = 'FOREIGN KEY'
      and constraint_name = 'job_applications_job_id_fkey'
  ) then
    alter table public.job_applications drop constraint job_applications_job_id_fkey;
  end if;
end $$;

-- Optional lightweight snapshot for Firebase-only jobs (title, companyName, logoUrl, applyUrl, location, source).
alter table public.saved_jobs
  add column if not exists job_source text not null default 'supabase',
  add column if not exists job_snapshot jsonb;

alter table public.job_applications
  add column if not exists job_source text not null default 'supabase',
  add column if not exists job_snapshot jsonb;

comment on column public.saved_jobs.job_snapshot is
  'Optional denormalized snapshot for Firebase-only jobs (null for legacy Supabase jobs).';
comment on column public.job_applications.job_snapshot is
  'Optional denormalized snapshot for Firebase-only jobs (null for legacy Supabase jobs).';
