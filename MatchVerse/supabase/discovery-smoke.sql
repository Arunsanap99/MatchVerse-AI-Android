begin;
do $$
declare actor_id uuid; test_id uuid:=gen_random_uuid();expected int;
begin
 select id into strict actor_id from public.profiles where role='admin' limit 1;
 select count(*) into expected from public.profiles p left join public.candidate_preferences cp on p.id=cp.user_id where coalesce(cp.announcements,true);
 if has_table_privilege('authenticated','public.hiring_announcements','INSERT') or has_table_privilege('anon','public.promotions','UPDATE') then raise exception 'Unexpected permissions'; end if;
 perform set_config('test.actor',actor_id::text,true);
 perform set_config('test.eligible',expected::text,true);
end $$;
set local role service_role;
do $$
declare message_id uuid:=gen_random_uuid();
begin
 insert into public.hiring_announcements(id,actor,title,body) values(message_id,current_setting('test.actor')::uuid,'Rollback QA','Internal transaction only');
 if (select count(*) from public.notifications where dedup_key like 'announcement:'||message_id||':%')<>current_setting('test.eligible')::int then raise exception 'Announcement count'; end if;
 update public.promotions set starts_at=now()+interval '1 day' where destination='https://skillverse.web.app' and ends_at is null;
end $$;
set local role anon;
do $$ begin
 if exists(select 1 from public.promotions where starts_at>now()) then raise exception 'Scheduling failed'; end if;
end $$;
rollback;