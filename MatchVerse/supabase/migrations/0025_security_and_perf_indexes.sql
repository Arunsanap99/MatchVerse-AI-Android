-- MatchVerse: Additive, idempotent performance & expiry-sweep indexes.
-- Zero destructive operations; safe for online execution.

-- Accelerates the 5-minute UTC expiry worker (status = 'published' and expires_at <= now())
create index if not exists idx_jobs_published_expires_at
  on public.jobs (expires_at asc)
  where status = 'published' and expires_at is not null;

-- Accelerates default newest-first public job listings & matches
create index if not exists idx_jobs_published_posted_id
  on public.jobs (posted_at desc nulls last, id asc)
  where status = 'published';

-- Accelerates user-scoped notification, saved job, application & interview lists/deletes
create index if not exists idx_notifications_user_created
  on public.notifications (user_id, created_at desc);

create index if not exists idx_job_applications_user_updated
  on public.job_applications (user_id, updated_at desc);

create index if not exists idx_saved_jobs_user_created
  on public.saved_jobs (user_id, created_at desc);

create index if not exists idx_interviews_user_scheduled
  on public.interviews (user_id, scheduled_at asc);
