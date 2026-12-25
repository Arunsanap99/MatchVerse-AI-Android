// Run only with explicit approval for creation and cleanup in the selected project.
import { createApp } from '../dist/app.js';
import { getSupabaseAdminClient, getSupabaseUserClient } from '../dist/lib/supabase.js';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createNotificationAndPush } from '../dist/services/notifications/pushSender.js';
if (process.env.APPROVED_TEMPORARY_USERS !== 'yes')
  throw Error('Temporary users and cleanup must be approved');
const admin = getSupabaseAdminClient();
const created = [];
const server = createApp().listen(0, '127.0.0.1');
let path, channel, first;
function ok(r) {
  if (r.error) throw Error('Supabase request failed ' + (r.error.code || r.error.status));
  return r.data;
}
async function fixture() {
  const email = 'mv-' + randomUUID() + '@example.com';
  const password = randomUUID() + 'Aa1!';
  const { user } = ok(await admin.auth.admin.createUser({ email, password, email_confirm: true }));
  created.push(user.id);
  const auth = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { session } = ok(await auth.auth.signInWithPassword({ email, password }));
  const token = session.access_token;
  const db = auth;
  return { id: user.id, db, token };
}
try {
  first = await fixture();
  const second = await fixture();
  const api = async (route, method = 'GET', body, expected = 200) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/' + route, {
      method,
      headers: { Authorization: 'Bearer ' + first.token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, expected, route + ' returned ' + res.status);
    return res.json();
  };
  await api('admin/me', 'GET', undefined, 403);
  console.log('PASS candidate sign-in and forbidden admin');
  const text = 'Resume\nEducation: B.Tech Computer Science\nSkills: Python, React, JavaScript, SQL. 2 years of experience.\nProjects: Built a dashboard.';
  path = first.id + '/test.txt';
  ok(await first.db.storage.from('resumes').upload(path, Buffer.from(text), { contentType: 'text/plain' }));
  ok(await first.db.from('resumes').insert({ user_id: first.id, file_name: 'test.txt', storage_path: path }));
  assert.ok((await second.db.storage.from('resumes').download(path)).error);
  assert.equal(ok(await second.db.from('resumes').select('id').eq('user_id', first.id)).length, 0);
  console.log('PASS private upload and second-account isolation');
  const parsed = await api('candidate/resume/parse-file', 'POST', {
    fileName: 'test.txt',
    mimeType: 'text/plain',
    base64Content: Buffer.from(text).toString('base64'),
  });
  assert.ok(parsed.extracted.skills.includes('python'));
  const analysis=ok(await first.db.from('current_analysis').select('id,parsed_data').single());
 assert.equal(analysis.parsed_data.analyzed,true);
 for(const invalid of ['Tax Invoice No 123. Skills: Python. Education: University. Projects: Built dashboard.', 'Certificate of Completion in Education and Skills. Projects: Portfolio.']){
 const response=await api('candidate/resume/validate','POST',{fileName:'bad.txt',mimeType:'text/plain',base64Content:Buffer.from(invalid).toString('base64')},422);
 assert.match(response.error,/does not appear to be a resume/);
 }
 assert.equal(ok(await first.db.from('current_analysis').select('id').single()).id,analysis.id);
 console.log('PASS rejected replacements preserved previous resume');
 assert.equal(ok(await second.db.from('current_analysis').select('id').eq('user_id',first.id)).length,0);
 ok(await first.db.from('resume_match_cache').upsert({user_id:first.id,resume_id:analysis.id,context_key:'test',results:[]}));
 assert.equal(ok(await second.db.from('resume_match_cache').select('resume_id')).length,0);
 console.log('PASS resume snapshot and match cache isolation');
  const { items } = await api('candidate/matches?limit=5');
  assert.ok(items.length && items[0].match.reasons.length);
  const job = items[0].job;
  console.log('PASS resume parsing, matching and discovery');
  await api('candidate/saved-jobs/' + job.id, 'POST', {});
  const { item } = await api('candidate/applications', 'PUT', { jobId: job.id, status: 'saved' });
  await api(
    'candidate/interviews',
    'POST',
    {
      applicationId: item.id,
      companyName: job.companyName,
      roleTitle: job.title,
      scheduledAt: new Date(Date.now() + 86400000).toISOString(),
    },
    201,
  );
  assert.equal(ok(await second.db.from('job_applications').select('id').eq('user_id', first.id)).length, 0);
  const interview=ok(await first.db.from('interviews').select('id').single())
ok(await first.db.from('interviews').update({preparation:['Review role'],result_note:'Personal notes'}).eq('id',interview.id).select('id').single())
assert.equal(ok(await second.db.from('interviews').select('id').eq('id',interview.id)).length,0)
assert.ok((await first.db.from('source_credentials').select('source_id')).error)
assert.ok((await first.db.from('scan_control').select('id')).error)
console.log('PASS tracker, bookmarks, interview and control isolation')
  ok(await first.db.from('interviews').delete().eq('id',interview.id).select('id').single());
 console.log('PASS interview deletion');
  await first.db.realtime.setAuth(first.token);
  channel = first.db.channel('test-' + first.id);
  let seen = false;
  channel.on(
    'postgres_changes',
    { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + first.id },
    () => {
      seen = true;
    },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Realtime timeout')), 15000);
    channel.on('system',{},event=>{
      if(event.extension==='postgres_changes'&&event.status==='ok'){clearTimeout(timer);console.log('Postgres subscription ready');resolve()}
    });
    channel.subscribe((s) => {
      console.log('Realtime state',s);
      if(s==='CHANNEL_ERROR'||s==='TIMED_OUT'){clearTimeout(timer);reject(Error(s))}
    });
  });

 const note = {
    userId: first.id,
    title: 'Isolation check',
    body: 'Internal test',
    kind: 'system',
    dedupKey: randomUUID(),
  };
  assert.ok((await createNotificationAndPush(note)).stored);
  assert.ok((await createNotificationAndPush(note)).skippedDuplicate);
  for (let i = 0; i < 120 && !seen; i++) await new Promise((resolve) => setTimeout(resolve, 250));
  const visible=ok(await first.db.from('notifications').select('id').eq('dedup_key',note.dedupKey));
  assert.equal(visible.length,1);
  assert.ok(seen);
  console.log('PASS notification Realtime and deduplication');
} finally {
  server.close();
  if (channel) await first.db.removeChannel(channel);
  if (path) ok(await admin.storage.from('resumes').remove([path]));
  for (const id of created) ok(await admin.auth.admin.deleteUser(id));
  await first?.db.realtime.disconnect();
  await admin.realtime.disconnect();
  console.log('Cleaned temporary accounts:', created.length);
}
