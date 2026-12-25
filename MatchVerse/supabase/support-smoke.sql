begin;
do $test$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); t uuid; r uuid:=gen_random_uuid();
begin
 insert into auth.users(id,email) values(a,a||'@example.invalid'),(b,b||'@example.invalid');
 insert into public.candidate_preferences(user_id,email_support,email_jobs,email_interviews)
 values(a,true,true,true) on conflict(user_id) do update set email_support=true,email_jobs=true,email_interviews=true;
 perform set_config('request.jwt.claim.sub',a::text,true);
 set local role authenticated;
 insert into public.support_tickets(user_id,request_key,category,subject,body) values(a,'one','support','test','private') returning id into t;
 begin
  update public.support_tickets set priority='urgent' where id=t;
  raise exception 'user moderation allowed';
 exception when insufficient_privilege then null; end;
 begin
  perform 1 from public.email_queue;
  raise exception 'queue exposed';
 exception when insufficient_privilege then null; end;
 reset role;
 set local role service_role;
 insert into public.support_replies(id,ticket_id,admin_id,body) values(r,t,b,'reply');
 insert into public.support_replies(id,ticket_id,admin_id,body) values(r,t,b,'reply') on conflict(id) do nothing;
 insert into public.notifications(user_id,title,kind) values(a,'test','job_match'),(a,'test','interview'),(b,'test','job_match');
 if (select count(*) from public.email_queue where user_id=a)<>4 or exists(select from public.email_queue where user_id=b) then raise exception 'queue mismatch'; end if;
 reset role;
 set local role authenticated;
 if not exists(select from public.support_replies where id=r) then raise exception 'reply missing'; end if;
 perform set_config('request.jwt.claim.sub',b::text,true);
 if exists(select from public.support_replies where id=r) or exists(select from public.support_tickets where id=t) then raise exception 'cross user read'; end if;
 begin
 insert into public.support_tickets(user_id,request_key,category,subject,body) values(a,'two','bug','test','private');
 raise exception 'cross user insert';
 exception when insufficient_privilege then null; end;
 reset role;
end $test$;
rollback;