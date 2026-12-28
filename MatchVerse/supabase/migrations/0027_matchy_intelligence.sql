-- Additive, idempotent migration for Matchy AI Complete Intelligence Upgrade.
-- Safe to run multiple times; backend gracefully falls back if not yet applied.
begin;

alter table public.matchy_knowledge
  add column if not exists category text not null default 'general',
  add column if not exists keywords text[] not null default '{}'::text[],
  add column if not exists version text not null default '2026-12-28.1',
  add column if not exists updated_at timestamptz not null default now();

create table if not exists public.matchy_config (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  system_prompt text not null default '',
  support_email text not null default 'matchverseai.support@gmail.com',
  knowledge_version text not null default '2026-12-28.1',
  ai_provider_order text not null default 'gemini,groq',
  enabled_tools text[] not null default array[
    'get_catalog_stats',
    'search_jobs',
    'get_company_info',
    'get_my_matches',
    'explain_match_score',
    'get_my_applications',
    'get_my_saved_jobs',
    'get_my_subscription',
    'check_coupon',
    'get_app_version_status',
    'get_my_support_tickets',
    'get_support_contact',
    'draft_support_ticket'
  ]::text[],
  updated_at timestamptz not null default now()
);

insert into public.matchy_config (id) values (true) on conflict (id) do nothing;

create table if not exists public.matchy_analytics (
  id uuid primary key default gen_random_uuid(),
  topic text not null check (length(topic) between 1 and 90),
  language text not null default 'English',
  provider text not null default 'local',
  tools_used text[] not null default '{}'::text[],
  latency_ms integer not null default 0 check (latency_ms >= 0),
  status text not null default 'ok' check (status in ('ok', 'fallback', 'blocked', 'disabled', 'error')),
  escalated boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists matchy_analytics_created_at_idx
  on public.matchy_analytics (created_at desc);

alter table public.matchy_config enable row level security;
alter table public.matchy_analytics enable row level security;

revoke all on public.matchy_config, public.matchy_analytics from public, anon, authenticated;
grant all on public.matchy_config, public.matchy_analytics to service_role;

drop policy if exists matchy_config_public_read on public.matchy_config;
create policy matchy_config_public_read
  on public.matchy_config for select
  to authenticated
  using (true);
grant select (id, enabled, support_email, knowledge_version) on public.matchy_config to authenticated;

notify pgrst, 'reload schema';
commit;
