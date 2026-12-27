-- MatchVerse: Allow authenticated users to delete only their own notifications
-- Non-destructive and idempotent.

grant delete on table public.notifications to authenticated;

do $policy$
begin
if not exists(select 1 from pg_policies where schemaname='public' and tablename='notifications' and policyname='notifications_delete_own') then
create policy "notifications_delete_own"
  on public.notifications
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

end if;
end $policy$;
