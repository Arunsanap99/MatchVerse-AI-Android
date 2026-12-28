-- Optional, idempotent trigram indexes for fast company/title search across 38k+ jobs.
-- Safe to run on Supabase free tier.
begin;

create extension if not exists pg_trgm;

create index if not exists idx_jobs_company_name_trgm
  on public.jobs using gin (company_name gin_trgm_ops)
  where status = 'published';

create index if not exists idx_jobs_title_trgm
  on public.jobs using gin (title gin_trgm_ops)
  where status = 'published';

commit;
