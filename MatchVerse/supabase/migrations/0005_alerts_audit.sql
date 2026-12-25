alter table public.candidate_preferences add column work_modes text[] not null default '{}',
 add column minimum_score smallint not null default 65 check (minimum_score between 0 and 100);
create table public.admin_events(
 id bigint generated always as identity primary key, actor uuid not null,
 action text not null, target text not null, outcome integer not null,
 created_at timestamptz not null default now());
create table public.push_queue(
 notification_id uuid references public.notifications(id) on delete cascade,
 device_id uuid references public.user_devices(id) on delete cascade,
 attempts smallint not null default 0, next_try timestamptz not null default now(),
 ticket text, finished_at timestamptz, primary key(notification_id,device_id));
alter table public.push_queue enable row level security;
alter table public.admin_events enable row level security;
revoke all on public.push_queue,public.admin_events from anon,authenticated,public;
grant select,insert on public.admin_events to service_role;
grant select,insert,update on public.push_queue to service_role;
create index push_due on public.push_queue(next_try) where finished_at is null;
create index reminders_due on public.interviews(scheduled_at) where not reminder_sent;
create index jobs_feed on public.jobs(posted_at desc nulls last,id) where status='published';
revoke insert,update,delete on public.notifications from authenticated;
grant update(read) on public.notifications to authenticated;
create function public.mv_enqueue() returns trigger language plpgsql set search_path='' as $$
begin
 insert into public.push_queue(notification_id,device_id)
 select new.id,d.id from public.user_devices d
 where d.user_id=new.user_id and d.enabled on conflict do nothing;
 return new;
end $$;
revoke execute on function public.mv_enqueue() from public,anon,authenticated;
create trigger mv_enqueue after insert on public.notifications for each row execute function public.mv_enqueue();
