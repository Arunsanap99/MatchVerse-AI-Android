-- Aggregate only. No user IDs, email addresses or job descriptions leave this function.
create function public.mv_admin_metrics(p_since timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'totalJobs',count(*) filter(where status='published'),
 'hiddenJobs',count(*) filter(where status='hidden'),
 'expiredJobs',count(*) filter(where status='expired'),
 'draftJobs',count(*) filter(where status='draft'),
 'jobsToday',count(*) filter(where created_at>=p_since),
 'remoteJobs',count(*) filter(where status='published' and remote),
 'internJobs',count(*) filter(where status='published' and title ilike '%intern%'),
 'techJobs',count(*) filter(where status='published' and skills @> array['Tech']),
 'nonTechJobs',count(*) filter(where status='published' and skills @> array['Non-Tech']),
 'totalUsers',(select count(*) from public.profiles),
 'registrations',(select count(*) from public.profiles where created_at>=p_since),
 'totalCompanies',(select count(*) from public.companies),
 'activeSources',(select count(*) from public.job_sources where enabled),
 'devices',(select count(*) from public.user_devices where enabled),
 'applicationsCount',(select count(*) from public.job_applications),
 'tracked',(select count(*) from public.job_applications where created_at>=p_since),
 'saved',(select count(*) from public.saved_jobs where created_at>=p_since),
 'resumesCount',(select count(*) from public.resumes),
 'uploads',(select count(*) from public.resumes where created_at>=p_since),
 'validated',(select count(*) from public.resumes where created_at>=p_since and parsed_data->>'validated'='true'),
 'requests',(select count(*) from public.support_tickets where created_at>=p_since),
 'openTickets',(select count(*) from public.support_tickets where status='open'),
 'resolvedTickets',(select count(*) from public.support_tickets where status='resolved'),
 'lastScanAt',(select max(started_at) from public.scan_runs),
 'completedScans',(select count(*) from public.scan_runs where status='completed'),
 'failedScans',(select count(*) from public.scan_runs where status='failed'),
 'nextCron',(select to_jsonb(c) from (select id,name,next_run_at,last_status from public.cron_schedules where enabled order by next_run_at limit 1)c)
) from public.jobs
$$;
revoke all on function public.mv_admin_metrics(timestamptz) from public,anon,authenticated;
grant execute on function public.mv_admin_metrics(timestamptz) to service_role;
