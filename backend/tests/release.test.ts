import { it } from 'node:test';
import assert from 'node:assert/strict';
import { boardFor, verifier } from '../src/services/ingestion/urlVerifier.js';
import { approvedPortal } from '../src/services/ingestion/portal.js';
import {
  semantic,
  eligible,
  extractResumeProfileFromText,
  scoreJobMatch,
} from '../src/services/matching/matchingEngine.js';
import { extractTextFromResumeBuffer } from '../src/services/matching/resumeParser.js';
import { enrichSkills } from '../src/services/matching/gemini.js';
it('checks the exact ATS tenant and company before requesting a feed', async () => {
  const url = 'https://jobs.lever.co/cred/d2c9fa0b-b0c2-455c-97fe-36b7c1918716';
  assert.ok(boardFor('lever', 'CRED', url));
  for (const invalid of [
    url + '?redirect=x',
    url.replace('https:', 'http:'),
    url.replace('lever.co', 'lever.co.example.org'),
    url.replace('cred', 'unknown'),
  ])
    assert.equal(boardFor('lever', 'CRED', invalid), undefined);
  assert.equal(boardFor('lever', 'Groww', url), undefined);
  assert.equal(
    await verifier()({
      source_id: 'lever',
      company_name: 'CRED',
      apply_url: url,
      title: '',
      expires_at: '2020-01-01',
    }),
    'dead',
  );
});
it('keeps restricted sources out of browser sessions', () => {
  process.env.APPROVED_EMPLOYER_ORIGINS = 'https://www.linkedin.com,https://careers.example.org';
  assert.throws(() => approvedPortal('https://www.linkedin.com/jobs'));
  assert.throws(() => approvedPortal('https://careers.example.org.evil.test/'));
  assert.equal(approvedPortal('https://careers.example.org/jobs').pathname, '/jobs');
});
it('recognizes role aliases and filters explicit eligibility requirements', () => {
  assert.equal(semantic('SDE Bangalore'), semantic('Software Engineer Bengaluru'));
  assert.equal(eligible(0, false, false, 'Minimum of 3 years experience'), false);
  assert.equal(eligible(3, true, false, ''), false);
  assert.equal(eligible(0, false, false, 'Internship'), true);
});
it('extracts a text resume and produces deterministic evidence without network', async () => {
  process.env.ENABLE_GEMINI = 'false';
  const text = await extractTextFromResumeBuffer(
    Buffer.from('Skills: Python, SQL, React'),
    'text/plain',
    'cv.txt',
  );
  const p = extractResumeProfileFromText(text);
  assert.deepEqual((await enrichSkills([text]))[0], p.skills);
  const m = scoreJobMatch(
    { ...p, targetRoles: ['SDE'], preferredLocations: [], remoteOnly: false },
    {
      id: 'unit',
      title: 'Software Engineer',
      companyName: '',
      skills: ['python', 'sql'],
      location: null,
      remote: false,
    },
  );
  assert.deepEqual(m.matchedSkills, ['python', 'sql']);
  assert.ok(m.reasons.length > 0);
});

import { seal, unseal } from '../src/services/ingestion/credentials.js';
import { available } from '../src/services/ingestion/control.js';
import { matchesTerms } from '../src/services/matching/matchingEngine.js';
import { randomBytes } from 'node:crypto';
it('isolates stored keys by source and uses fresh nonces', () => {
  const old = process.env.MV_CREDENTIAL_KEY;
  process.env.MV_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  try {
    const input = { key: 'test-only' };
    const sealed = seal('one', input);
    assert.notEqual(seal('one', input), sealed);
    assert.deepEqual(unseal('one', sealed), input);
    assert.throws(() => unseal('two', sealed));
  } finally {
    if (old) process.env.MV_CREDENTIAL_KEY = old;
    else delete process.env.MV_CREDENTIAL_KEY;
  }
});
it('gates restricted platforms and handles location aliases', () => {
  for (const id of ['linkedin', 'naukri', 'hiredoor', 'internshala', 'unstop', 'indeed'])
    assert.equal(available(id), false);
  assert.ok(available('greenhouse'));
  assert.ok(
    matchesTerms(['entry', 'india'], {
      title: 'Engineering Intern',
      skills: [],
      companyName: '',
      location: 'Bangalore',
      remote: false,
    }),
  );
});
it('matches employer-hosted Greenhouse references without accepting foreign domains', () => {
  const url = 'https://stripe.com/jobs/search?gh_jid=8358823';
  assert.ok(boardFor('greenhouse', 'Stripe', url));
  assert.equal(boardFor('greenhouse', 'Airbnb', url), undefined);
  assert.equal(boardFor('greenhouse', 'Stripe', url + '&extra=1'), undefined);
});

import {vector,similarity,relatedSearch} from '../src/services/matching/concepts.js'
it('infers related roles without relaxing location constraints',()=>{
 assert.ok(relatedSearch(['mobile','engineer','pune'],'Android Developer Pune','Android Developer'))
 assert.equal(relatedSearch(['mobile','engineer','pune'],'Android Developer Mumbai','Android Developer'),false)
 assert.ok(similarity(vector('AWS Terraform'),vector('Cloud DevOps')).score>0)
 assert.equal(similarity(vector('AWS Terraform'),vector('Figma UX')).score,0)
})

it('restricts the new ATS boards to their official links',()=>{
  const url='https://jobs.smartrecruiters.com/Freshworks/744000168700409';
  assert.ok(boardFor('smartrecruiters','Freshworks',url));
  assert.ok(!boardFor('smartrecruiters','Freshworks',url.replace('Freshworks','Other')));
  assert.ok(boardFor('workable','Trexquant Investment','https://apply.workable.com/j/098ED84D17'));
  assert.ok(!boardFor('workable','Trexquant Investment','https://apply.workable.com/j/098ED84D17?redirect=other'));
});

it('shares one timeout retry per board and respects rate limits', async () => {
  const row = { source_id:'workable', company_name:'Trexquant Investment', title:'test',
    apply_url:'https://apply.workable.com/j/098ED84D17' };
  let calls=0;
  const check=verifier(async () => {
    if (++calls === 1) throw Object.assign(new Error('timeout'), {name:'TimeoutError'});
    return [{sourceId:row.source_id,companyName:row.company_name,title:row.title,applyUrl:row.apply_url}];
  });
  assert.deepEqual(await Promise.all([check(row),check(row)]),['ok','ok']);
  assert.equal(calls,2);
  const limited=verifier(async()=>{calls++;throw Error('HTTP 429 fetching feed')});
  assert.equal(await limited(row),'error');
  assert.equal(calls,3);
});

it('requires matching Druva path and Greenhouse query IDs',()=>{
 const url='https://www.druva.com/why-druva/explore/careers/jobs/7727374002/?gh_jid=7727374002';
 assert.ok(boardFor('greenhouse','Druva',url));
 for(const invalid of [url+'0',url.replace('www.druva.com','example.org'),url+'&redirect=x'])assert.equal(boardFor('greenhouse','Druva',invalid),undefined);
});

import {scanMessage} from '../src/services/ingestion/runner.js';
it('keeps credentials and URL parameters out of scan logs',()=>{
 const result=scanMessage('error https://example.org/path?token=private api_key=private Bearer private test@example.org');
 assert.doesNotMatch(result,/private|example/);
});

it('rechecks an empty ATS feed once before quarantining the board', async () => {
  let calls=0;
  const row={source_id:'lever',company_name:'Paytm',title:'Fixture',apply_url:'https://jobs.lever.co/paytm/11111111-1111-1111-1111-111111111111'};
  const check=verifier(async()=>++calls===1?[]:[{sourceId:row.source_id,companyName:row.company_name,title:row.title,applyUrl:row.apply_url}]);
  assert.equal(await check(row),'ok');
  assert.equal(calls,2);
});

it('rejects an aggregator-only link and accepts an exact live employer posting across sources', async () => {
  const applyUrl = 'https://jobs.lever.co/cred/d2c9fa0b-b0c2-455c-97fe-36b7c1918716/apply';
  const posting = {sourceId:'lever',companyName:'CRED',title:'Engineer',applyUrl};
  const row = {source_id:'referral',company_name:'CRED',title:'Engineer',apply_url:applyUrl};
  const check = verifier(async () => [posting]);
  assert.equal(await check(row), 'ok');
  assert.notEqual(await check({...row, title:'Accountant'}), 'ok');
  assert.notEqual(await check({...row, apply_url:'https://www.arbeitnow.com/jobs/companies/cred/engineer'}), 'ok');
  assert.notEqual(await check({...row, apply_url:applyUrl + '?redirect=other'}), 'ok');
});
