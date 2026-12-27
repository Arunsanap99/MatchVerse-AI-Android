-- Only the invalidation counter is visible to signed-in clients.
create table public.mv_config_versions (
  id bigint generated always as identity primary key,
  key text not null check (key ~ '^(feature|plan|coupon|offer):[a-z0-9_-]{1,64}$'),
  version integer not null check (version>0),
  state text not null check (state in ('draft','published','paused','archived')),
  audience text not null check (audience in ('public','selected','test')),
  targets uuid[] not null default '{}',
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=16000),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  actor uuid not null,
  created_at timestamptz not null default now(),
  check (ends_at is null or ends_at>starts_at),
  check (audience<>'selected' or cardinality(targets)>0),
  check (audience<>'public' or key like 'feature:%'),
  unique(key,version)
);
create index mv_config_effective on public.mv_config_versions(key,version desc) where state<>'draft';
create table public.mv_config_signal(
  id boolean primary key default true check(id),
  revision bigint not null default 0,
  changed_at timestamptz not null default now()
);
insert into public.mv_config_signal(id) values(true);
create table public.mv_config_usage(
  account uuid not null, feature text not null, day date not null,
  used integer not null check(used>=0), primary key(account,feature,day)
);
alter table public.scan_control add column if not exists verification_warnings integer not null default 0;
alter table public.mv_config_versions enable row level security;
alter table public.mv_config_signal enable row level security;
alter table public.mv_config_usage enable row level security;
revoke all on public.mv_config_versions,public.mv_config_signal,public.mv_config_usage from public,anon,authenticated;
grant select,insert on public.mv_config_versions to service_role;
grant select,update on public.mv_config_signal to service_role;
grant select,insert,update on public.mv_config_usage to service_role;
grant select on public.mv_config_signal to authenticated;
create policy mv_signal_read on public.mv_config_signal for select to authenticated using(true);
alter publication supabase_realtime add table public.mv_config_signal;
create function public.mv_config_notify() returns trigger language plpgsql set search_path='' as $$
begin
  if new.state <> 'draft' then
    update public.mv_config_signal set revision=revision+1,changed_at=clock_timestamp() where id;
  end if;
  return new;
end $$;
revoke all on function public.mv_config_notify() from public,anon,authenticated;
create trigger mv_config_published after insert on public.mv_config_versions
for each row execute function public.mv_config_notify();

-- A single transaction returns the revision, effective releases, and next schedule boundary.
create function public.mv_config_snapshot() returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'revision',(select revision from public.mv_config_signal where id),
    'now',now(),
    'next',(select min(starts_at) from public.mv_config_versions where state='published' and starts_at>now()),
    'items',coalesce((select jsonb_agg(to_jsonb(r)-'actor') from (
      select distinct on (key) * from public.mv_config_versions
      where state<>'draft' and (state<>'published' or starts_at<=now()) order by key,version desc
    ) r where r.state='published' and (r.ends_at is null or r.ends_at>now())),'[]'::jsonb)
  )
$$;
create function public.mv_consume(p_account uuid,p_feature text,p_limit integer)
returns boolean language plpgsql set search_path='' as $$
begin
  if p_limit<1 or p_limit is null then return false; end if;
  insert into public.mv_config_usage(account,feature,day,used)
    values(p_account,p_feature,(now() at time zone 'UTC')::date,1)
    on conflict (account,feature,day) do update set used=public.mv_config_usage.used+1
    where public.mv_config_usage.used<p_limit;
  return found;
end $$;
revoke all on function public.mv_config_snapshot(), public.mv_consume(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.mv_config_snapshot(), public.mv_consume(uuid,text,integer) to service_role;
