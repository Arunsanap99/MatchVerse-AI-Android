-- MatchVerse: Register & enable authorized independent-search lead sources
-- Uses authorized Tavily/Exa public search APIs to discover official employer/ATS/exact LinkedIn /jobs/view/ URLs only.
-- Never scrapes Talentd, Freshershunt, FreshersVoice, or Weekday directly.

insert into public.job_sources (id, name, kind, enabled, requires_key, config)
values
  (
    'talentd',
    'Talentd (Independent Search)',
    'aggregator_api',
    true,
    false,
    '{"group":"india_portal","integration_status":"implemented_verified","permits_automated_fetch":"yes","access_note":"Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes Talentd directly.","intervalMinutes":180}'::jsonb
  ),
  (
    'freshershunt',
    'Freshershunt (Independent Search)',
    'aggregator_api',
    true,
    false,
    '{"group":"india_portal","integration_status":"implemented_verified","permits_automated_fetch":"yes","access_note":"Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes Freshershunt directly.","intervalMinutes":180}'::jsonb
  ),
  (
    'freshersvoice',
    'FreshersVoice (Independent Search)',
    'aggregator_api',
    true,
    false,
    '{"group":"india_portal","integration_status":"implemented_verified","permits_automated_fetch":"yes","access_note":"Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes FreshersVoice directly.","intervalMinutes":180}'::jsonb
  ),
  (
    'weekday',
    'Weekday (Independent Search)',
    'aggregator_api',
    true,
    false,
    '{"group":"india_portal","integration_status":"implemented_verified","permits_automated_fetch":"yes","access_note":"Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes Weekday directly.","intervalMinutes":180}'::jsonb
  )
on conflict (id) do update
set
  name = excluded.name,
  kind = excluded.kind,
  enabled = true,
  requires_key = false,
  config = excluded.config;
