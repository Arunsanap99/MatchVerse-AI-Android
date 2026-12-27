-- MatchVerse: Allow authenticated users to delete only their own notifications
-- Non-destructive and idempotent.

grant delete on table public.notifications to authenticated;

drop policy if exists "notifications_delete_own" on public.notifications;
create policy "notifications_delete_own"
  on public.notifications
  for delete
  to authenticated
  using (user_id = (select auth.uid()));
