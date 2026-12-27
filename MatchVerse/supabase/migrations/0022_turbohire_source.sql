-- MatchVerse: TurboHire ATS Source & Scheduled Incremental Scan
-- Non-destructive and idempotent.

insert into public.job_sources (id, name, kind, enabled, requires_key, config)
values (
  'turbohire',
  'TurboHire ATS',
  'ats',
  true,
  false,
  jsonb_build_object(
    'portals', jsonb_build_array(
      jsonb_build_object(
        'orgId', '1c82f8f3-64fb-4912-9c5a-80143a12084c',
        'subdomain', 'byteridge',
        'companyName', 'Byteridge Software Private Limited',
        'portalUrl', 'https://byteridge.turbohire.co/dashboardv2?orgId=1c82f8f3-64fb-4912-9c5a-80143a12084c&type=0',
        'orgUrl', 'https://byteridge.com/',
        'enabled', true,
        'pageType', '0',
        'discoveredAt', now(),
        'lastStatus', 'pending',
        'robotsDisallowed', true,
        'robotsCrawlDelaySec', 3600
      )
    )
  )
)
on conflict (id) do nothing;

insert into public.cron_schedules (
  id, name, description, enabled, schedule_kind, hour_ist, minute_ist, interval_minutes, next_run_at
) values (
  'turbohire_incremental',
  'TurboHire Incremental Scrape',
  'Daily incremental scan of registered TurboHire company career portals at 6:30 AM IST.',
  true, 'daily_ist', 6, 30, null,
  ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '6 hours 30 minutes') at time zone 'Asia/Kolkata')
    + case when (now() at time zone 'Asia/Kolkata') >= (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '6 hours 30 minutes')
           then interval '1 day' else interval '0 days' end
)
on conflict (id) do nothing;
