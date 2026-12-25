import '../src/config/env.ts';
import { getSupabaseAdminClient } from '../src/lib/supabase.ts';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
if (process.env.APPROVED_TEMPORARY_USERS !== 'yes') throw Error('Needs approval');
const root = getSupabaseAdminClient();
const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const ok = (r) => {
  if (r.error) throw Error('database status ' + r.error.code);
  return r.data;
};
function moduleFor(name) {
  if (name.endsWith('supabase')) return { getSupabaseClient: () => client, isSupabaseConfigured: true };
  const source = readFileSync('../MatchVerse/src/lib/' + name.split('/').pop() + '.ts', 'utf8');
  const m = { exports: {} };
  new Function('module', 'require', transformSync(source, { loader: 'ts', format: 'cjs' }).code)(
    m,
    moduleFor,
  );
  return m.exports;
}
const { deviceMatches,careerPlan } = moduleFor('deviceMatches');
let user;
try {
  const email = 'mv-' + randomUUID() + '@example.com',
    password = randomUUID() + 'a!B2';
  user = ok(await root.auth.admin.createUser({ email, password, email_confirm: true })).user;
  const { session } = ok(await client.auth.signInWithPassword({ email, password }));
  assert.ok((await deviceMatches(user.id, undefined, 0)).needsResume);
  const analysis = moduleFor('matchingEngine').extractResumeProfileFromText(
    'Python React SQL Git JavaScript. Graduate B.Tech Computer Science. Projects: built a portal.',
  );
  const row = ok(
    await client
      .from('resumes')
      .insert({
        user_id: user.id,
        storage_path: user.id + '/isolated-test.txt',
        file_name: 'isolated-test.txt',
        parsed_data: { ...analysis, analyzed: true },
      })
      .select('id')
      .single(),
  );
  const m = await deviceMatches(user.id, undefined, 0);
  assert.ok(m.items.length > 0);
  assert.ok(!m.items.some((x) => /\b(senior|manager|director|principal|staff|lead)\b/i.test(x.job.title)));
  const plan=await careerPlan(user.id);
  assert.equal(plan.total,m.total);
  assert.ok(plan.roles.length>0 && plan.skills.length>0);
  console.log('PASS learning plan',plan.skills.length,plan.roles.length);
  const result = ok(await client.from('resume_match_cache').select('results').single());
  assert.equal(result.results.length, m.total);
  assert.ok(result.results.every(([,n],i,a)=>n>=0 && n<=100 && (!i || n<=a[i-1][1])));
  assert.equal(new Set(result.results.map(([id])=>id)).size,m.total);
  const next=await deviceMatches(user.id,undefined,25);
  assert.deepEqual(next.items.map(x=>x.job.id),result.results.slice(25,50).map(([id])=>id));
  const selected=await deviceMatches(user.id,undefined,0,{score:0,days:0,pay:false,remote:true});
  assert.ok(selected.items.every(x=>x.job.remote));
  const high=await deviceMatches(user.id,undefined,0,{score:95,days:0,pay:false});
  assert.equal(high.total,result.results.filter(([,n])=>n>=95).length);
  const paid=await deviceMatches(user.id,undefined,0,{score:0,days:0,pay:true});
  assert.ok(paid.items.every(x=>x.job.salaryText));
  console.log('PASS score order, pagination, unique IDs, remote',selected.total,'95%+',high.total,'pay disclosed',paid.total);
  console.log(
    'PASS mobile matching against live jobs, eligible',
    m.total,
    'distinct scores',
    new Set(result.results.map((v) => v[1])).size,
  );
  ok(await client.from('resumes').delete().eq('id', row.id));
  assert.ok((await deviceMatches(user.id, undefined, 0)).needsResume);
  assert.equal(ok(await client.from('resume_match_cache').select('resume_id')).length, 0);
  console.log('PASS no resume, persisted results, reset');
} finally {
  if (user) {
    ok(await root.auth.admin.deleteUser(user.id));
    console.log('Temporary account removed');
  }
}
