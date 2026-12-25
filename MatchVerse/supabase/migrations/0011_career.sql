begin;
create table public.learning_steps(
 user_id uuid not null default auth.uid() references auth.users on delete cascade,
 step text not null check(length(step) between 1 and 160),
 completed_at timestamptz not null default now(),primary key(user_id,step));
create table public.matchy_knowledge(
 id uuid primary key default gen_random_uuid(),topic text not null unique check(length(topic) between 2 and 90),
 answer text not null check(length(answer) between 5 and 700), enabled boolean not null default false);
create table public.matchy_feedback(
 id uuid primary key default gen_random_uuid(),user_id uuid default auth.uid() not null references auth.users on delete cascade,
 topic text not null check(length(topic) between 1 and 90),helpful boolean not null,
 created_at timestamptz default now() not null);
create table public.match_preferences(
 id boolean primary key default true check(id),gap_threshold int not null default 55 check(gap_threshold between 10 and 95),
 semantic_tiebreak boolean not null default true);
insert into public.match_preferences default values;
insert into public.matchy_knowledge(topic,answer,enabled) values
('Resume upload OCR skills','In Upload Resume, choose a readable resume and check the extracted skills before using Matches. For a failed scan try a text PDF. Never send your resume in chat.',true),
('Score match eligibility','Scores compare your analyzed resume with a listing, including skills, target role, location and experience. A match is not an employer decision. Open the listing for reasons.',true),
('Applications status tracking','Applications shows your recorded status. Only the employer can confirm selection. Open the application to review or change your own tracker.',true),
('Job search filters salary','Jobs supports role, location and company filters. Pay listed shows disclosed compensation only. Apply through the employer page.',true),
('Interview preparation reminders','Open Interview Prep to review questions, schedule an interview and check reminders. Verify notification permissions on your phone.',true),
('Login OTP email password','Check spam and use only the newest code. Wait for the resend timer. Never share an OTP or password. Use Forgot Password for password recovery.',true);
alter table public.learning_steps enable row level security;
alter table public.matchy_knowledge enable row level security;
alter table public.matchy_feedback enable row level security;
alter table public.match_preferences enable row level security;
revoke all on public.learning_steps,public.matchy_knowledge,public.matchy_feedback,public.match_preferences from public,anon,authenticated;
grant all on public.learning_steps,public.matchy_knowledge,public.matchy_feedback,public.match_preferences to service_role;
grant select,delete on public.learning_steps to authenticated;
grant insert(step) on public.learning_steps to authenticated;
grant insert(topic,helpful) on public.matchy_feedback to authenticated;
grant select on public.match_preferences,public.matchy_knowledge to authenticated;
create policy steps_owner on public.learning_steps for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
create policy feedback_owner on public.matchy_feedback for insert to authenticated with check(user_id=auth.uid());
create policy published_help on public.matchy_knowledge for select to authenticated using(enabled);
create policy matching_settings_read on public.match_preferences for select to authenticated using(true);
notify pgrst,'reload schema';
commit;