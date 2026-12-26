-- MatchVerse: Targeted Performance Indexes (idempotent, zero behavior change)

create index if not exists idx_jobs_source_status_created
  on public.jobs (source_id, status, created_at desc);

create index if not exists idx_jobs_status_remote_posted
  on public.jobs (status, remote, posted_at desc nulls last);

create index if not exists idx_jobs_status_company_name
  on public.jobs (status, company_name asc);

create index if not exists idx_scan_runs_finished_completed
  on public.scan_runs (finished_at desc)
  where status = 'completed';

create index if not exists idx_companies_name_asc
  on public.companies (name asc);
