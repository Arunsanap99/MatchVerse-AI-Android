create table public.scan_control (
 id int primary key default 1 check(id=1),
 enabled boolean not null default false, minutes int not null default 180 check(minutes between 15 and 1440),
 next_at timestamptz not null default now(), lease_until timestamptz, worker uuid,
 pending text[] not null default '{}', failed text[] not null default '{}',
 current_source text, total int not null default 0, completed int not null default 0,
 stop_requested boolean not null default false, phase text not null default 'idle',
 revision int not null default 0, updated_at timestamptz not null default now()
);
insert into public.scan_control(id) values(1);
create table public.source_credentials(
 source_id text primary key references public.job_sources(id), ciphertext text not null,
 updated_at timestamptz not null default now());
alter table public.scan_control enable row level security;
alter table public.source_credentials enable row level security;
revoke all on public.scan_control,public.source_credentials from public,anon,authenticated;
grant select,insert,update on public.scan_control,public.source_credentials to service_role;
alter table public.interviews add column preparation text[] not null default '{}',
 add column result_note text check(length(result_note)<=2000);
alter table public.candidate_preferences add column deadline_alerts boolean not null default true,
 add column application_alerts boolean not null default true;
create table public.application_events(
 id uuid primary key default gen_random_uuid(),
 application_id uuid not null references public.job_applications(id) on delete cascade,
 provider text not null check(length(provider) between 1 and 100),
 external_id text not null, message text not null check(length(message) between 1 and 500),
 verified_at timestamptz not null default now(), unique(provider,external_id));
alter table public.application_events enable row level security;
revoke all on public.application_events from public,anon,authenticated;
grant select on public.application_events to authenticated;
grant select,insert on public.application_events to service_role;
create policy owner_events on public.application_events for select to authenticated using
(exists(select 1 from public.job_applications a where a.id=application_id and a.user_id=(select auth.uid())));
create index events_by_application on public.application_events(application_id, verified_at desc);
create function public.notify_verified_event() returns trigger language plpgsql set search_path='' as $$
begin
 insert into public.notifications(user_id,title,body,kind,job_id,dedup_key)
 select a.user_id,'Verified application update',new.message,'application',a.job_id,'event:'||new.id
 from public.job_applications a left join public.candidate_preferences p on a.user_id=p.user_id
 where a.id=new.application_id and coalesce(p.application_alerts,true)
 on conflict(dedup_key) do nothing;
 return new;
end $$;
revoke execute on function public.notify_verified_event() from public,anon,authenticated;
create trigger verified_update after insert on public.application_events for each row execute function public.notify_verified_event();
alter publication supabase_realtime add table public.interviews,public.application_events;
