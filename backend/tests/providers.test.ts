import assert from 'node:assert/strict';
import { it } from 'node:test';
import { z } from 'zod';
import { structured,providerStatus } from '../src/services/matching/providers.js';
import { prepare, categories } from '../src/services/matching/questions.js';
import { enrichSkills } from '../src/services/matching/gemini.js';
import { verifyMail, drainMail, template } from '../src/services/notifications/mail.js';
it('falls back from a rate limit, coalesces duplicate prompts, validates JSON and caches', async () => {
  const original = global.fetch;
  let calls = 0;
  Object.assign(process.env, {
    ENABLE_GEMINI: 'true',
    ENABLE_GROQ: 'true',
    GEMINI_API_KEY: 'test',
    GROQ_API_KEY: 'test',
    AI_PROVIDER_ORDER: 'gemini,groq',
    AI_REQUESTS_PER_MINUTE: '10',
  });
  try {
    global.fetch = async (url, init) => {
      calls++;
      if (String(url).includes('googleapis'))
        return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
      const prompt = JSON.parse(String(init?.body)).messages[0].content;
      const content =
        prompt === 'bad'
          ? '{}'
          : prompt === 'ready'
            ? '{"ok":true}'
            : '{"skills":[["Python","fabricated","React"]]}';
      return Response.json({ choices: [{ message: { content } }] });
    };
    const run = () => structured('unit', 'ready', z.object({ ok: z.boolean() }));
    const [a, b] = await Promise.all([run(), run()]);
    assert.equal(providerStatus()[0].lastResult,'Quota or rate limit');
    assert.equal(providerStatus()[1].lastResult,'Validated response');
    assert.deepEqual(a, b);
    assert.equal(a?.provider, 'groq');
    await run();
    assert.equal(calls, 2);
    let source='local';const rows = await enrichSkills(['Skills: Python React'],p=>{source=p});assert.equal(source,'groq');
    assert.ok(rows[0].includes('python'));
    assert.ok(!rows[0].includes('fabricated'));
    assert.equal(calls, 3);
    assert.equal(await structured('unit', 'bad', z.object({ ok: z.boolean() })), null);
    assert.equal(calls, 4);
  } finally {
    global.fetch = original;
  }
});
it('works without provider keys and makes no requests', async () => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  assert.equal(await structured('test', 'ready', z.object({ ok: z.boolean() })), null);
  assert.ok((await enrichSkills(['Skills: React, SQL']))[0].includes('sql'));
});
it('builds all five interview categories with suggested answers and personal context', () => {
  const data = prepare({
    role: 'Android Developer',
    company: '',
    skills: ['Kotlin'],
    project: 'my capstone',
    years: 0,
  });
  for (const category of categories)
    assert.equal(data.filter((q) => q.category === category && q.answer.length > 35).length, 2);
  assert.ok(data.some((q) => q.question.includes('Kotlin')));
  assert.ok(data.some((q) => q.question.includes('my capstone')));
});
it('fails closed for missing SMTP credentials and escapes untrusted ticket text', async () => {
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  process.env.SMTP_ENABLED = 'true';
  process.env.ENABLE_EMAIL_WORKER = 'true';
  assert.equal((await verifyMail()).state, 'unconfigured');
  await drainMail();
  for (const k of ['ticket', 'reply', 'job_match', 'interview'] as const) {
    const mail = template(k, '<img src=x> & text');
    assert.ok(mail.subject.includes('MatchVerse'));
    assert.ok(!mail.html.includes('<img'));
    assert.ok(mail.html.includes('&lt;img'));
  }
});

import {extractJsonLdJobs} from '../src/services/ingestion/playwrightWorker.js'
it('reads nested structured data on approved employer pages without visiting third parties',()=>{
 const payload={itemListElement:[{item:{'@type':['JobPosting'],identifier:{value:'unit'},url:'/opening/1'}},{item:{'@type':'JobPosting',url:'http://invalid.test/'}}]}
 const parsed=extractJsonLdJobs('<script type="application/ld+json">'+JSON.stringify(payload)+'</script>','unit','https://example.org/careers')
 assert.equal(parsed.length,1)
 assert.equal(parsed[0].applyUrl,'https://example.org/opening/1')
})

it('handles malformed links and nested graph lists without dropping sibling postings',()=>{
 const data={'@graph':[{'@type':'ItemList',itemListElement:[{item:{'@type':'JobPosting',url:'https://[',title:'Invalid'}},{item:{'@type':'JobPosting',url:'/role',title:'Engineer',hiringOrganization:{name:'Example'},jobLocation:{address:{addressCountry:{name:'India'}}}}}]}]};
 const rows=extractJsonLdJobs('<script type="application/ld+json">'+JSON.stringify(data)+'</script>','unit','https://example.org/roles');
 assert.equal(rows.length,1);assert.equal(rows[0].country,'India');
});
import {sourceBlocker} from '../src/services/ingestion/control.js';
it('personal credentials cannot authorize restricted sources',()=>{
 for(const id of ['hiredoor','linkedin','naukri','foundit','internshala','unstop','indeed'])assert.ok(sourceBlocker(id),id);
 assert.equal(sourceBlocker('greenhouse'),null);
});
