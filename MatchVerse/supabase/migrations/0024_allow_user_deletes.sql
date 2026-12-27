-- MatchVerse: Ensure authenticated users can delete ONLY their own records
-- Never grants DELETE on global tables (jobs, companies, job_sources, etc.).
-- Non-destructive and idempotent.

grant delete on table public.notifications to authenticated;
grant delete on table public.job_applications to authenticated;
grant delete on table public.interviews to authenticated;
grant delete on table public.saved_jobs to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'notifications' and policyname = 'notifications_delete_own'
  ) then
    create policy "notifications_delete_own"
      on public.notifications for delete to authenticated
      using (user_id = (select auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'job_applications' and policyname = 'job_applications_delete_own'
  ) then
    create policy "job_applications_delete_own"
      on public.job_applications for delete to authenticated
      using (user_id = (select auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'interviews' and policyname = 'interviews_delete_own'
  ) then
    create policy "interviews_delete_own"
      on public.interviews for delete to authenticated
      using (user_id = (select auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'saved_jobs' and policyname = 'saved_jobs_delete_own'
  ) then
    create policy "saved_jobs_delete_own"
      on public.saved_jobs for delete to authenticated
      using (user_id = (select auth.uid()));
  end if;
end $$;
