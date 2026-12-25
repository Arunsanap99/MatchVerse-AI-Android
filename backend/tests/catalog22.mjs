import '../src/config/env.ts';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { transformSync } from 'esbuild';
import assert from 'node:assert/strict';
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false },
});
const code = transformSync(readFileSync('../MatchVerse/src/lib/jobsData.ts', 'utf8'), {
  loader: 'ts',
  format: 'cjs',
}).code;
const m = { exports: {} };
new Function('module', 'require', code)(m, () => ({
  isSupabaseConfigured: true,
  getSupabaseClient: () => db,
}));
const { fetchPublishedJobs, fetchPublishedJobById } = m.exports;
for (const category of [
  'All Jobs',
  'Latest Hiring',
  'Freshers',
  'Internships',
  'Experienced',
  'Remote',
  'Campus',
  'Off-Campus',
  'Companies',
]) {
  const page = await fetchPublishedJobs({ category });
  console.log(category, page.total);
  if (category === 'All Jobs') {
    assert.ok(page.total > 0);
    const job = await fetchPublishedJobById(page.items[0].id);
    assert.ok(job.applyUrl.startsWith('https://'));
    const company = await fetchPublishedJobs({ company: job.companyName, sort: 'Company' });
    assert.ok(company.items.every((j) => j.companyName.includes(job.companyName)));
    const next = await fetchPublishedJobs({ offset: 20 });
    assert.equal(new Set([...page.items, ...next.items].map((j) => j.applyUrl)).size, 40);
  }
  if (category === 'Remote') assert.ok(page.items.every((j) => j.remote));
}
for (const filter of [
  { sort: 'Salary', pay: true },
  { q: 'engineer' },
  { location: 'India' },
  { kind: 'full' },
])
  console.log('filters', (await fetchPublishedJobs(filter)).total);
const p = await db.from('promotions').select('id,destination');
assert.ok(p.data?.some((b) => b.destination === 'https://skillverse.web.app'));
assert.ok(
  (await db.from('promotions').update({ enabled: false }).eq('id', '00000000-0000-0000-0000-000000000000'))
    .error,
);
assert.ok((await db.from('current_analysis').select('id')).error);
console.log('PASS anonymous discovery, URLs, promotion visibility and restricted writes');
