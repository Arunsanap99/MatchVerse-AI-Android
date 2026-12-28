-- Safe, staged, non-destructive vacancy verification schema (v2).
-- Additive only: does NOT move existing published jobs to draft until vacancy_verified_at is backfilled.
begin;

alter table public.jobs add column if not exists vacancy_verified_at timestamptz;
alter table public.jobs add column if not exists vacancy_retry_at timestamptz;
alter table public.jobs add column if not exists vacancy_verification_evidence jsonb;

-- Shadow-mode trigger: clears stale verification timestamp when core identity changes,
-- without blanking out existing live published rows before backfill completes.
create or replace function public.gate_vacancy_publication()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.vacancy_verified_at := null;
  elsif (new.title, new.company_id, new.company_name, new.apply_url, new.source_id)
      is distinct from (old.title, old.company_id, old.company_name, old.apply_url, old.source_id) then
    new.vacancy_verified_at := null;
  end if;
  if new.status = 'published' and new.expires_at is not null and new.expires_at <= now() then
    new.status := 'expired';
    new.vacancy_retry_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists gate_vacancy_publication on public.jobs;
create trigger gate_vacancy_publication before insert or update on public.jobs
for each row execute function public.gate_vacancy_publication();

-- Candidates keep access to their own saved/applied job history.
drop policy if exists jobs_select_candidate_history on public.jobs;
create policy jobs_select_candidate_history on public.jobs for select to authenticated using (
  exists (select 1 from public.saved_jobs s where s.job_id = jobs.id and s.user_id = (select auth.uid()))
  or exists (select 1 from public.job_applications a where a.job_id = jobs.id and a.user_id = (select auth.uid()))
);

create index if not exists jobs_vacancy_retry on public.jobs(vacancy_retry_at, id)
where vacancy_retry_at is not null and status in ('published','draft');

-- Non-public staging table for malformed, expired or incomplete source records.
create table if not exists public.ingestion_unresolved (
  source_id text not null,
  evidence_key text not null,
  reason text not null,
  candidate jsonb not null,
  last_seen_at timestamptz not null default now(),
  primary key (source_id, evidence_key)
);

alter table public.ingestion_unresolved enable row level security;
revoke all on public.ingestion_unresolved from public, anon, authenticated;
grant select, insert, update on public.ingestion_unresolved to service_role;

notify pgrst, 'reload schema';
commit;
