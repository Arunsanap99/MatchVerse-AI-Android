-- MatchVerse: Direct Job Application URL System
-- Non-destructive and idempotent.
-- Separates company website, company careers page, job details page, and direct apply URL.

alter table public.jobs
  add column if not exists company_website_url text,
  add column if not exists company_careers_url text,
  add column if not exists job_details_url text,
  add column if not exists apply_url_kind text
    check (apply_url_kind is null or apply_url_kind in ('direct', 'listing', 'unavailable')),
  add column if not exists apply_url_verified_at timestamptz,
  add column if not exists apply_url_status integer;

create index if not exists idx_jobs_apply_url_kind
  on public.jobs (status, apply_url_kind)
  where status = 'published';
