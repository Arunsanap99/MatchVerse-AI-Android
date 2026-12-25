alter table public.candidate_preferences
 add column email_support boolean not null default false,
 add column email_jobs boolean not null default false,
 add column email_interviews boolean not null default false;

create table public.support_tickets (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users on delete cascade,
 request_key text not null check(length(request_key) between 1 and 128),
 category text not null check(category in ('support','bug','feedback','fake_job')),
 subject text not null check(length(subject)<=150 and btrim(subject)<>''),
 body text not null check(length(body)<=4000 and btrim(body)<>''),
 job_id uuid references public.jobs on delete set null,
 priority text not null default 'normal' check(priority in ('normal','high','urgent')),
 status text not null default 'open' check(status in ('open','in_progress','resolved')),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(user_id,request_key)
);
create index tickets_owner on public.support_tickets(user_id,created_at desc);
create index tickets_recent on public.support_tickets(created_at desc);
create index tickets_job on public.support_tickets(job_id);
create table public.support_replies (
 id uuid primary key default gen_random_uuid(),
 ticket_id uuid not null references public.support_tickets on delete cascade,
 admin_id uuid not null,
 body text not null check(length(body)<=4000 and btrim(body)<>''),
 created_at timestamptz not null default now()
);
create index replies_ticket on public.support_replies(ticket_id,created_at);
create table public.email_queue (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users on delete cascade,
 dedup_key text unique not null,
 kind text not null check(kind in ('ticket','reply','job_match','interview')),
 body text not null,
 status text not null default 'pending' check(status in ('pending','retry','sending','sent','failed','skipped','review')),
 attempts integer not null default 0, last_error text,
 next_try timestamptz not null default now(),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index email_due on public.email_queue(status,next_try);
create index email_owner on public.email_queue(user_id);
create index email_recent on public.email_queue(updated_at desc);
alter table public.support_tickets enable row level security;
alter table public.support_replies enable row level security;
alter table public.email_queue enable row level security;
revoke all on public.support_tickets,public.support_replies,public.email_queue from public,anon,authenticated;
grant select,insert,update on public.support_tickets,public.support_replies,public.email_queue to service_role;
grant select on public.support_tickets,public.support_replies to authenticated;
grant insert(user_id,request_key,category,subject,body,job_id) on public.support_tickets to authenticated;
create policy ticket_read on public.support_tickets for select to authenticated using(user_id=(select auth.uid()));
create policy ticket_create on public.support_tickets for insert to authenticated with check(
 user_id=(select auth.uid()) and ((category='fake_job' and exists(select 1 from public.jobs j where j.id=job_id))
 or (category<>'fake_job' and job_id is null)));
create policy reply_read on public.support_replies for select to authenticated using(
 exists(select 1 from public.support_tickets t where t.id=ticket_id and t.user_id=(select auth.uid())));
alter publication supabase_realtime add table public.support_tickets,public.support_replies;

create function public.mv_support_mail() returns trigger language plpgsql security definer set search_path='' as $$
declare recipient uuid; event_kind text; msg text;
begin
 if tg_table_name='support_tickets' then
  recipient:=new.user_id; event_kind:='ticket'; msg:='Your request was received. Reference '||new.id;
 elsif tg_table_name='support_replies' then
  select user_id into recipient from public.support_tickets where id=new.ticket_id;
  event_kind:='reply'; msg:='Open Help Center to read the reply to request '||new.ticket_id;
  insert into public.notifications(user_id,title,body,kind,dedup_key)
   values(recipient,'New support reply',msg,'system','support:'||new.id) on conflict(dedup_key) do nothing;
 else
  recipient:=new.user_id; event_kind:=new.kind; msg:=concat_ws(' - ',new.title,new.body);
 end if;
 insert into public.email_queue(user_id,dedup_key,kind,body)
 select recipient,event_kind||':'||new.id,event_kind,msg from public.candidate_preferences p
 where p.user_id=recipient and case event_kind
  when 'job_match' then p.email_jobs and p.job_alerts_enabled
  when 'interview' then p.email_interviews and p.interview_reminders_enabled
  else p.email_support end
 on conflict(dedup_key) do nothing;
 return new;
end $$;
revoke execute on function public.mv_support_mail() from public,anon,authenticated;
create trigger ticket_mail after insert on public.support_tickets for each row execute function public.mv_support_mail();
create trigger reply_mail after insert on public.support_replies for each row execute function public.mv_support_mail();
create trigger alert_mail after insert on public.notifications for each row when (new.kind in ('job_match','interview')) execute function public.mv_support_mail();
