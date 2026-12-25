-- Local draft only, after 0012. Keep secrets, user profiles and resume content out of history.
begin;
create table public.mv_config_history(
 id bigint generated always as identity primary key,
 resource text not null, record_key text not null, change_type text not null,
 prior jsonb, current_value jsonb, created_at timestamptz not null default now()
);
alter table public.mv_config_history enable row level security;
revoke all on public.mv_config_history from public,anon,authenticated,service_role;
grant select on public.mv_config_history to service_role;
create index mv_config_history_recent on public.mv_config_history(resource,record_key,created_at desc);
create function public.mv_log_config_change() returns trigger language plpgsql security definer set search_path='' as $$
declare
 fields text[];
 a jsonb;
 b jsonb;
begin
 if tg_table_schema <> 'public' then raise exception 'Unexpected schema'; end if;
 fields:=case tg_table_name
  when 'job_sources' then array['id','enabled']
  when 'scan_control' then array['id','enabled','minutes']
  when 'match_preferences' then array['id','semantic_tiebreak','gap_threshold']
  when 'mv_public_config' then array['id','support_email']
  when 'mv_releases' then array['code','version','minimum','sha256','enabled']
  when 'promotions' then array['id','enabled','placements','starts_at','ends_at','priority','duration']
  else null end;
 if fields is null then raise exception 'Unexpected resource'; end if;
 if tg_op <> 'INSERT' then
  select jsonb_object_agg(k,v) into a from jsonb_each(to_jsonb(old)) as p(k,v) where k=any(fields);
 end if;
 if tg_op <> 'DELETE' then
  select jsonb_object_agg(k,v) into b from jsonb_each(to_jsonb(new)) as p(k,v) where k=any(fields);
 end if;
 if a is distinct from b then
  insert into public.mv_config_history(resource,record_key,change_type,prior,current_value)
  values(tg_table_name,coalesce(b->>'id',a->>'id',b->>'code',a->>'code'),tg_op,a,b);
 end if;
 return null;
end $$;
revoke all on function public.mv_log_config_change() from public,anon,authenticated,service_role;
create trigger mv_source_history after update of enabled on public.job_sources for each row execute function public.mv_log_config_change();
create trigger mv_schedule_history after update of enabled,minutes on public.scan_control for each row execute function public.mv_log_config_change();
create trigger mv_match_history after update on public.match_preferences for each row execute function public.mv_log_config_change();
create trigger mv_contact_history after update on public.mv_public_config for each row execute function public.mv_log_config_change();
create trigger mv_release_history after insert or update on public.mv_releases for each row execute function public.mv_log_config_change();
create trigger mv_promotion_history after insert or update or delete on public.promotions for each row execute function public.mv_log_config_change();
commit;
