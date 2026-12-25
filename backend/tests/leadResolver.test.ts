import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyJobMetadata,
  parseRelativePostedAt,
  resolveOfficialApplyUrlFromAtsJobs,
} from '../src/services/ingestion/leadResolver.js';

test('resolves discovery lead to verified official ATS URL and rejects aggregators', () => {
  const verified = [
    {
      companyName: 'Stripe',
      title: 'Software Engineer',
      applyUrl: 'https://hiredoor.in/jobs/stripe-software-engineer',
    },
    {
      companyName: 'Stripe',
      title: 'Software Engineer, Platform',
      applyUrl: 'https://boards.greenhouse.io/stripe/jobs/12345',
    },
  ];
  assert.equal(
    resolveOfficialApplyUrlFromAtsJobs({ companyName: 'Stripe', title: 'Software Engineer' }, verified),
    'https://boards.greenhouse.io/stripe/jobs/12345',
  );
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
