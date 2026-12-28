import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExactJobSearchQuery,
  discoverExactJobUrl,
  selectVerifiedSearchDestination,
} from '../src/services/ingestion/exactJobSearch.js';

test('buildExactJobSearchQuery includes company, title, requisition ID, and city', () => {
  const q = buildExactJobSearchQuery({
    companyName: 'Stripe',
    title: 'Software Engineer Intern',
    location: 'Bengaluru, India',
    requisitionId: 'REQ-42',
  });
  assert.equal(q, '"Stripe" "Software Engineer Intern" "REQ-42" Bengaluru');
});

test('selectVerifiedSearchDestination prefers official ATS, accepts exact LinkedIn, and blocks aggregators/generic search', () => {
  const input = { companyName: 'Acme Corp', title: 'Backend Engineer', location: 'Bengaluru, India' };
  const query = buildExactJobSearchQuery(input);

  const official = selectVerifiedSearchDestination(
    input,
    [
      { url: 'https://devsunite.com/jobs/acme-backend', title: 'Acme Corp Backend Engineer' },
      { url: 'https://www.linkedin.com/jobs/search/?keywords=acme', title: 'Acme Corp Backend Engineer Jobs' },
      { url: 'https://www.linkedin.com/jobs/view/3987654321', title: 'Backend Engineer - Acme Corp' },
      { url: 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab', title: 'Acme Corp - Backend Engineer' },
    ],
    'brave',
    query,
  );
  assert.equal(official.status, 'matched');
  assert.equal(official.destinationType, 'official_ats_apply');
  assert.equal(official.url, 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab/apply');
  assert.equal(official.linkedinJobId, '3987654321');

  const linkedinOnly = selectVerifiedSearchDestination(
    input,
    [
      { url: 'https://hiredoor.in/jobs/acme-backend', title: 'Acme Corp Backend Engineer' },
      { url: 'https://www.linkedin.com/jobs/view/backend-engineer-3987654321', title: 'Backend Engineer at Acme Corp' },
    ],
    'google_cse',
    query,
  );
  assert.equal(linkedinOnly.status, 'matched');
  assert.equal(linkedinOnly.destinationType, 'linkedin_exact_job');
  assert.equal(linkedinOnly.url, 'https://www.linkedin.com/jobs/view/3987654321');
});

test('discoverExactJobUrl reports missing authorized provider explicitly and caches results when configured', async () => {
  const input = { companyName: 'Globex', title: 'Data Analyst', location: 'Remote' };
  const noKey = await discoverExactJobUrl(input, { provider: null, skipCache: true });
  assert.equal(noKey.status, 'no_authorized_search_provider');
  assert.equal(noKey.url, null);

  let calls = 0;
  const matched = await discoverExactJobUrl(input, {
    provider: 'serper',
    skipCache: true,
    fetchCandidates: async () => {
      calls++;
      return [{ url: 'https://jobs.ashbyhq.com/globex/12345678-1234-1234-1234-1234567890ab', title: 'Globex Data Analyst' }];
    },
  });
  assert.equal(calls, 1);
  assert.equal(matched.status, 'matched');
  assert.equal(matched.destinationType, 'official_ats_apply');
});
