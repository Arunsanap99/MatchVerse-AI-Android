-- MatchVerse Phase 2 Batch 2 / Phase 3: Job Catalog, Sources, Scan Tracking & RLS
-- Non-destructive and idempotent.
-- DO NOT run automatically — review and execute manually in Supabase SQL Editor after approval.

-- 1. Companies
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  website text,
  careers_url text,
  logo_url text,
  industry text,
  location text,
  ats_type text check (
    ats_type is null or ats_type in (
      'greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters',
      'workday', 'recruitee', 'personio', 'breezy', 'pinpoint',
      'jazzhr', 'bamboohr', 'dover', 'rippling', 'teamtailor',
      'oracle_cloud', 'successfactors', 'icims', 'jobvite',
      'zohorecruit', 'comeet', 'manatal'
    )
  ),
  ats_identifier text,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Job sources (unique id prevents duplicate registry rows)
create table if not exists public.job_sources (
  id text primary key check (id ~ '^[a-z0-9_]+$'),
  name text not null,
  kind text not null check (kind in ('public_api', 'rss', 'ats', 'govt_api', 'aggregator_api', 'career_page')),
  enabled boolean not null default true,
  requires_key boolean not null default false,
  config jsonb not null default '{}'::jsonb,
  last_scan_at timestamptz,
  last_status text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Jobs (canonical, deduplicated with merged sources[])
create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,
  canonical_key text not null,
  company_id uuid references public.companies(id) on delete set null,
  company_name text not null,
  title text not null,
  location text,
  country text,
  remote boolean not null default false,
  employment_type text,
  experience_level text,
  min_years integer check (min_years is null or min_years >= 0),
  max_years integer check (max_years is null or max_years >= 0),
  salary_min numeric check (salary_min is null or salary_min >= 0),
  salary_max numeric check (salary_max is null or salary_max >= 0),
  salary_currency text,
  salary_text text,
  description_text text,
  apply_url text not null check (apply_url ~* '^https?://'),
  source_id text references public.job_sources(id) on delete set null,
  sources jsonb not null default '[]'::jsonb,
  skills text[] not null default '{}'::text[],
  status text not null default 'published' check (status in ('published', 'expired', 'hidden', 'draft')),
  posted_at timestamptz,
  expires_at timestamptz,
  last_seen_at timestamptz not null default now(),
  fts tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(company_name, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(location, '')), 'C') ||
    setweight(to_tsvector('english', coalesce(description_text, '')), 'D')
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_jobs_years_range check (max_years is null or min_years is null or max_years >= min_years),
  constraint chk_jobs_salary_range check (salary_max is null or salary_min is null or salary_max >= salary_min)
);

create index if not exists idx_jobs_fts on public.jobs using gin (fts);
create index if not exists idx_jobs_skills_gin on public.jobs using gin (skills);
create index if not exists idx_jobs_status_posted on public.jobs (status, posted_at desc nulls last);
create index if not exists idx_jobs_canonical_key on public.jobs (canonical_key);
create index if not exists idx_jobs_company_id on public.jobs (company_id);
create index if not exists idx_jobs_source_id on public.jobs (source_id);
create index if not exists idx_jobs_expires_at on public.jobs (expires_at) where expires_at is not null;
create index if not exists idx_jobs_remote on public.jobs (remote) where status = 'published';

-- 4. Job intelligence (FK cascade eliminates orphan records)
create table if not exists public.job_intelligence (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  normalized_skills text[] not null default '{}'::text[],
  requirements jsonb not null default '{}'::jsonb,
  freshness_score real,
  updated_at timestamptz not null default now()
);

-- 5. Scan runs & errors (admin / server-only)
create table if not exists public.scan_runs (
  id uuid primary key default gen_random_uuid(),
  source_id text references public.job_sources(id) on delete set null,
  status text not null check (status in ('running', 'completed', 'failed', 'cancelled')),
  jobs_fetched integer not null default 0 check (jobs_fetched >= 0),
  jobs_inserted integer not null default 0 check (jobs_inserted >= 0),
  jobs_updated integer not null default 0 check (jobs_updated >= 0),
  jobs_expired integer not null default 0 check (jobs_expired >= 0),
  error_count integer not null default 0 check (error_count >= 0),
  meta jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists idx_scan_runs_source_started on public.scan_runs (source_id, started_at desc);

create table if not exists public.scan_errors (
  id uuid primary key default gen_random_uuid(),
  scan_run_id uuid references public.scan_runs(id) on delete cascade,
  source_id text,
  stage text not null,
  message text not null,
  context jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_scan_errors_scan_run_id on public.scan_errors (scan_run_id);

-- 6. updated_at trigger helper (fixed search_path)
create or replace function public.handle_catalog_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.handle_catalog_updated_at() from public, anon, authenticated;

drop trigger if exists trg_companies_updated_at on public.companies;
create trigger trg_companies_updated_at
  before update on public.companies
  for each row execute function public.handle_catalog_updated_at();

drop trigger if exists trg_job_sources_updated_at on public.job_sources;
create trigger trg_job_sources_updated_at
  before update on public.job_sources
  for each row execute function public.handle_catalog_updated_at();

drop trigger if exists trg_jobs_updated_at on public.jobs;
create trigger trg_jobs_updated_at
  before update on public.jobs
  for each row execute function public.handle_catalog_updated_at();

-- 7. Least-privilege grants & strict RLS
revoke all on table public.companies from anon, authenticated;
revoke all on table public.job_sources from anon, authenticated;
revoke all on table public.jobs from anon, authenticated;
revoke all on table public.job_intelligence from anon, authenticated;
revoke all on table public.scan_runs from anon, authenticated;
revoke all on table public.scan_errors from anon, authenticated;

grant select on table public.companies to anon, authenticated;
grant select on table public.jobs to anon, authenticated;

grant all on table public.companies to service_role;
grant all on table public.job_sources to service_role;
grant all on table public.jobs to service_role;
grant all on table public.job_intelligence to service_role;
grant all on table public.scan_runs to service_role;
grant all on table public.scan_errors to service_role;

alter table public.companies enable row level security;
alter table public.job_sources enable row level security;
alter table public.jobs enable row level security;
alter table public.job_intelligence enable row level security;
alter table public.scan_runs enable row level security;
alter table public.scan_errors enable row level security;

-- Public read for companies and published jobs only; zero client writes.
drop policy if exists "companies_select_public" on public.companies;
create policy "companies_select_public"
  on public.companies
  for select
  to anon, authenticated
  using (true);

drop policy if exists "jobs_select_published" on public.jobs;
create policy "jobs_select_published"
  on public.jobs
  for select
  to anon, authenticated
  using (status = 'published');

-- Seed Tier 1 verified zero-key sources & ATS registry rows (idempotent)
insert into public.job_sources (id, name, kind, enabled, requires_key)
values
  ('remotive', 'Remotive', 'public_api', true, false),
  ('arbeitnow', 'Arbeitnow', 'public_api', true, false),
  ('himalayas', 'Himalayas', 'public_api', true, false),
  ('jobicy', 'Jobicy', 'public_api', true, false),
  ('greenhouse', 'Greenhouse ATS', 'ats', true, false),
  ('lever', 'Lever ATS', 'ats', true, false),
  ('ashby', 'Ashby ATS', 'ats', true, false),
  ('workable', 'Workable ATS', 'ats', true, false),
  ('smartrecruiters', 'SmartRecruiters ATS', 'ats', true, false)
on conflict (id) do nothing;
