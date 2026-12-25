create table public.promotions (
 id uuid primary key default gen_random_uuid(),
 title text not null check(length(trim(title)) between 1 and 80),
 body text not null check(length(trim(body)) between 1 and 350),
 cta text not null check(length(trim(cta)) between 1 and 60),
 destination text not null check(destination ~ '^https://skillverse[.]web[.]app(/[^[:space:]]*)?$'),
 enabled boolean not null default false,
 starts_at timestamptz not null default now(),
 ends_at timestamptz check(ends_at>starts_at)
);
alter table public.promotions enable row level security;
revoke all on public.promotions from public,anon,authenticated;
grant select on public.promotions to authenticated,anon;
grant select,insert,update on public.promotions to service_role;
create policy live_promotions on public.promotions for select to anon,authenticated using(enabled and starts_at<=now() and (ends_at is null or ends_at>now()));
insert into public.promotions(title,body,cta,destination,enabled) values ('Explore SkillVerse AI','Learn new skills, practice coding, build your resume, prepare for interviews and accelerate your career with SkillVerse AI.','Explore SkillVerse AI','https://skillverse.web.app',true);

alter table public.candidate_preferences add column latest_hiring boolean not null default false,
 add column follow_up_alerts boolean not null default false,
 add column announcements boolean not null default true;

create table public.hiring_announcements (
 id uuid primary key, actor uuid not null references auth.users(id),
 title text not null check(length(trim(title)) between 1 and 90),
 body text not null check(length(trim(body)) between 1 and 400),
 created_at timestamptz default now()
);
alter table public.hiring_announcements enable row level security;
revoke all on public.hiring_announcements from public,anon,authenticated;
grant select,insert on public.hiring_announcements to service_role;
create function public.notify_announcement() returns trigger language plpgsql set search_path='' as $$
begin
 if not exists(select 1 from public.profiles where id=new.actor and role='admin') then raise insufficient_privilege; end if;
 insert into public.notifications(user_id,title,body,kind,dedup_key)
 select p.id,new.title,new.body,'system','announcement:'||new.id||':'||p.id
 from public.profiles p left join public.candidate_preferences cp on cp.user_id=p.id
 where coalesce(cp.announcements,true) on conflict (dedup_key) do nothing;
 return new;
end $$;
revoke all on function public.notify_announcement() from public,anon,authenticated;
create trigger send_announcement after insert on public.hiring_announcements for each row execute function public.notify_announcement();

create or replace view public.active_listings with(security_invoker=true) as
 select distinct on (apply_url) * from public.jobs
 where status='published' and (expires_at is null or expires_at>now())
 and apply_url ~ '^https://(jobs[.]lever[.]co|jobs[.]ashbyhq[.]com|jobs[.]smartrecruiters[.]com|apply[.]workable[.]com|((job-boards|boards)([.]eu)?[.])greenhouse[.]io|www[.]druva[.]com|stripe[.]com|www[.]mongodb[.]com|www[.]okta[.]com|www[.]rubrik[.]com|careers[.]datadoghq[.]com|careers[.]airbnb[.]com)/'
 order by apply_url,posted_at desc nulls last,id;
grant select on public.active_listings to anon,authenticated,service_role;
create view public.current_analysis with(security_invoker=true) as
 select distinct on (user_id) user_id,id,parsed_data,created_at from public.resumes
 order by user_id,created_at desc,id;
revoke all on public.current_analysis from public,anon;
grant select on public.current_analysis to authenticated,service_role;
create table public.resume_match_cache(
 user_id uuid not null references auth.users(id) on delete cascade,
 resume_id uuid primary key references public.resumes(id) on delete cascade,
 context_key text not null check(length(context_key)<4096),
 results jsonb not null check(jsonb_typeof(results)='array' and pg_column_size(results)<1000000),
 created_at timestamptz not null default now()
);
alter table public.resume_match_cache enable row level security;
revoke all on public.resume_match_cache from public,anon;
grant select,insert,update,delete on public.resume_match_cache to authenticated;
create policy own_resume_matches on public.resume_match_cache for all to authenticated
 using(user_id=auth.uid()) with check(user_id=auth.uid() and exists(select 1 from public.current_analysis a where a.id=resume_id and a.user_id=auth.uid() and a.parsed_data->>'analyzed'='true'));
create function public.clear_previous_scores() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from public.resume_match_cache where user_id=new.user_id;
 return new;
end $$;
revoke all on function public.clear_previous_scores() from public,anon,authenticated;
create trigger clear_resume_scores after insert or update of parsed_data on public.resumes for each row execute function public.clear_previous_scores();
