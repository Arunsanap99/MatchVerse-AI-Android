import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyJobMetadata,
  computeTitleSimilarity,
  isLocationCompatible,
  normalizeCompanyName,
  parseRelativePostedAt,
  resolveLeadWithEvidence,
  resolveOfficialApplyUrlFromAtsJobs,
} from '../src/services/ingestion/leadResolver.js';

test('normalizes corporate suffixes and aliases cleanly', () => {
  assert.equal(normalizeCompanyName('Stripe Inc.'), 'stripe');
  assert.equal(normalizeCompanyName('Nexvia Technologies Pvt. Ltd.'), 'nexvia');
  assert.equal(normalizeCompanyName('AWS'), 'amazon');
});

test('computes title similarity with role synonym normalization', () => {
  assert.ok(computeTitleSimilarity('SDE Intern', 'Software Engineer Intern') >= 0.6);
  assert.ok(computeTitleSimilarity('UX Designer', 'Backend Engineer') < 0.2);
});

test('checks location compatibility safely', () => {
  assert.equal(isLocationCompatible('India', 'Bengaluru, India'), true);
  assert.equal(isLocationCompatible('Remote', 'San Francisco, CA'), true);
  assert.equal(isLocationCompatible('Pune', 'Berlin, Germany'), false);
});

test('resolves discovery lead to verified official ATS URL with confidence score and rejects aggregators', () => {
  const verified = [
    {
      companyName: 'Stripe',
      title: 'Software Engineer Intern',
      location: 'Bengaluru, India',
      applyUrl: 'https://www.linkedin.com/jobs/view/stripe-software-engineer-intern',
      sourceId: 'linkedin',
    },
    {
      companyName: 'Stripe Inc.',
      title: 'Software Engineering Intern',
      location: 'Bengaluru, India',
      applyUrl: 'https://boards.greenhouse.io/stripe/jobs/12345',
      sourceId: 'greenhouse',
    },
  ];
  const res = resolveLeadWithEvidence(
    { companyName: 'Stripe', title: 'Software Engineer Intern', location: 'India' },
    verified,
  );
  assert.equal(res.matched, true);
  assert.ok(res.confidence >= 75);
  assert.equal(res.applyUrl, 'https://boards.greenhouse.io/stripe/jobs/12345');
  assert.equal(
    resolveOfficialApplyUrlFromAtsJobs({ companyName: 'UnknownCorp', title: 'Designer' }, verified),
    '',
  );
});

test('parses relative timestamps accurately', () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);
  assert.equal(parseRelativePostedAt('2h ago', now), new Date(now - 2 * 3_600_000).toISOString());
  assert.equal(parseRelativePostedAt('yesterday', now), new Date(now - 86_400_000).toISOString());
  assert.equal(parseRelativePostedAt('', now), null);
});

test('classifies internship, fresher, remote, and hybrid metadata', () => {
  assert.deepEqual(classifyJobMetadata({ title: 'SDE Intern (Remote)', location: 'Bengaluru' }), {
    employmentType: 'internship',
    workMode: 'remote',
    experienceLevel: 'internship',
  });
  assert.deepEqual(classifyJobMetadata({ title: 'Graduate Engineer Trainee', location: 'Pune Hybrid' }), {
    employmentType: 'full-time',
    workMode: 'hybrid',
    experienceLevel: 'fresher',
  });
});

test('India apprenticeship requires compatible location and job type', () => {
  const lead = {companyName:'NielsenIQ',title:'Apprentice - Data Operations Analyst',location:'India'};
  const job = {...lead,applyUrl:'https://jobs.smartrecruiters.com/NielsenIQ/744000168468409'};
  assert.equal(resolveLeadWithEvidence(lead,[{...job,location:'Subang Jaya, MY'}]).matched,false);
  assert.equal(resolveLeadWithEvidence(lead,[{...job,title:'Data Operations Analyst'}]).matched,false);
  assert.equal(resolveLeadWithEvidence(lead,[{...job,location:'Pune, IN'}]).matched,true);
});
