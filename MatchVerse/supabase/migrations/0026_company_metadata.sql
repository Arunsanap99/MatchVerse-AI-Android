-- Additive, idempotent migration for verified company branding and Company Overview metadata.
-- Safe to run multiple times; backend gracefully falls back if not yet applied.
begin;

alter table public.companies
  add column if not exists domain text,
  add column if not exists description text,
  add column if not exists headquarters text,
  add column if not exists founded_year integer check (founded_year is null or (founded_year >= 1750 and founded_year <= 2100)),
  add column if not exists employee_size text,
  add column if not exists company_type text,
  add column if not exists linkedin_url text,
  add column if not exists logo_source text,
  add column if not exists metadata_source text,
  add column if not exists metadata_updated_at timestamptz;

create index if not exists companies_domain_idx
  on public.companies (domain)
  where domain is not null;

commit;
