import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compareByFirstAddedDesc,
  evaluateJobEligibility,
  matchesSharedJobFilters,
} from '../services/catalog/jobEligibility.js';
import { mergeAndRankHybridJobs } from '../services/catalog/feedRanking.js';

const NOW = Date.parse('2027-01-02T00:00:00.000Z');
const RECENT = '2027-01-01T12:00:00.000Z';
const OLD_35D = '2026-11-28T00:00:00.000Z';

function baseJob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'job-1',
    title: 'Software Development Engineer',
    companyName: 'Acme Systems',
    location: 'Bengaluru, India',
    country: 'India',
    remote: false,
    status: 'published',
    applyUrl: 'https://careers.acme-systems.in/jobs/sde-101',
    applyUrlKind: 'direct',
    firstDiscoveredAt: RECENT,
    postedAt: RECENT,
    skills: ['TypeScript', 'Node.js'],
    ...overrides,
  };
}

test('eligible official, ATS, LinkedIn exact, and verified email URLs get strict priority order', () => {
  const official = evaluateJobEligibility(baseJob(), NOW);
  assert.equal(official.eligible, true);
  assert.equal(official.applicationPriority, 1);
  assert.equal(official.applicationMethod, 'official_url');

  const ats = evaluateJobEligibility(
    baseJob({ applyUrl: 'https://boards.greenhouse.io/acme/jobs/123456' }),
    NOW,
  );
  assert.equal(ats.eligible, true);
  assert.equal(ats.applicationPriority, 2);
  assert.equal(ats.applicationMethod, 'ats_url');

  const li = evaluateJobEligibility(
    baseJob({ applyUrl: 'https://www.linkedin.com/jobs/view/4432999999/' }),
    NOW,
  );
  assert.equal(li.eligible, true);
  assert.equal(li.applicationPriority, 4);
  assert.equal(li.applicationMethod, 'linkedin_vacancy');

  const email = evaluateJobEligibility(
    baseJob({ applyUrl: 'mailto:careers@acme-systems.in' }),
    NOW,
  );
  assert.equal(email.eligible, true);
  assert.equal(email.applicationPriority, 5);
  assert.equal(email.applicationMethod, 'verified_email');
});

test('phone-only, generic emails, unavailable, bare homepages, aggregators, and LinkedIn non-vacancies are excluded', () => {
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'tel:+919876543210' }), NOW).reason,
    'phone_only_rejected',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'mailto:support@acme-systems.in' }), NOW).reason,
    'generic_email_rejected',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'mailto:info@acme-systems.in' }), NOW).reason,
    'generic_email_rejected',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrlKind: 'unavailable' }), NOW).reason,
    'unavailable_application',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: '' }), NOW).reason,
    'missing_application_method',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'https://acme-systems.in/' }), NOW).reason,
    'bare_homepage_or_careers_url',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'https://acme-systems.in/careers' }), NOW).reason,
    'bare_homepage_or_careers_url',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'https://devsunite.com/jobs/123' }), NOW).reason,
    'aggregator_redirect',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'https://hiredoor.in/job/abc' }), NOW).reason,
    'aggregator_redirect',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ applyUrl: 'https://www.linkedin.com/jobs/search/?keywords=dev' }), NOW).reason,
    'linkedin_non_vacancy',
  );
});

test('junk titles, generic company names, inactive status, and 30-day expiry are strictly enforced', () => {
  assert.equal(evaluateJobEligibility(baseJob({ title: 'page_title' }), NOW).reason, 'invalid_title');
  assert.equal(evaluateJobEligibility(baseJob({ title: 'Careers' }), NOW).reason, 'invalid_title');
  assert.equal(evaluateJobEligibility(baseJob({ companyName: 'Company' }), NOW).reason, 'missing_company');
  assert.equal(evaluateJobEligibility(baseJob({ status: 'draft' }), NOW).reason, 'inactive_status');
  assert.equal(evaluateJobEligibility(baseJob({ status: 'expired' }), NOW).reason, 'inactive_status');
  assert.equal(
    evaluateJobEligibility(baseJob({ firstDiscoveredAt: null, postedAt: null }), NOW).reason,
    'missing_first_added_timestamp',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ firstDiscoveredAt: OLD_35D, postedAt: RECENT }), NOW).reason,
    'expired_30d_first_added',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ firstDiscoveredAt: RECENT, postedAt: OLD_35D }), NOW).eligible,
    true,
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ firstDiscoveredAt: null, postedAt: OLD_35D }), NOW).reason,
    'expired_30d_original_posted',
  );
  assert.equal(
    evaluateJobEligibility(baseJob({ expiresAt: '2027-01-01T00:00:00.000Z' }), NOW).reason,
    'expired_deadline',
  );
});

test('shared filters combine strictly with AND logic and reject unknown fields', () => {
  const sde = baseJob({ title: 'Backend Engineer', employmentType: 'Full-time', skills: ['Node.js', 'PostgreSQL'] });
  const sales = baseJob({
    id: 'job-2',
    title: 'Sales Account Executive',
    companyName: 'Beta Corp',
    location: 'Mumbai, India',
    skills: ['CRM'],
  });

  assert.equal(matchesSharedJobFilters(sde, { category: 'tech', market: 'india', company: 'acme', skill: 'node' }, NOW), true);
  assert.equal(matchesSharedJobFilters(sales, { category: 'tech', market: 'india' }, NOW), false);
  assert.equal(matchesSharedJobFilters(sde, { company: 'beta' }, NOW), false);
  assert.equal(matchesSharedJobFilters(sde, { location: 'Pune' }, NOW), false);
  assert.equal(matchesSharedJobFilters(baseJob({ location: '' }), { workMode: 'onsite' }, NOW), false);
  assert.equal(matchesSharedJobFilters(baseJob({ skills: [] }), { skill: 'react' }, NOW), false);
  assert.equal(matchesSharedJobFilters(baseJob({ country: 'United States', location: 'New York, USA' }), { market: 'india' }, NOW), false);
});

test('stable newest-first sorting uses firstAddedAt DESC and id ASC tie-breaker', () => {
  const items = [
    baseJob({ id: 'z-id', firstDiscoveredAt: RECENT }),
    baseJob({ id: 'a-id', firstDiscoveredAt: RECENT }),
    baseJob({ id: 'newer-id', firstDiscoveredAt: '2027-01-01T18:00:00.000Z' }),
  ];
  const sorted = [...items].sort(compareByFirstAddedDesc);
  assert.deepEqual(
    sorted.map((i) => i.id),
    ['newer-id', 'a-id', 'z-id'],
  );
});

test('mergeAndRankHybridJobs deduplicates and upgrades lower-priority LinkedIn URL to official URL', () => {
  const nowIso = new Date().toISOString();
  const liJob = baseJob({
    id: 'same-job',
    firstDiscoveredAt: nowIso,
    postedAt: nowIso,
    applyUrl: 'https://www.linkedin.com/jobs/view/4432999999/',
  });
  const officialJob = baseJob({
    id: 'same-job',
    firstDiscoveredAt: nowIso,
    postedAt: nowIso,
    applyUrl: 'https://careers.acme-systems.in/jobs/sde-101',
  });
  const merged = mergeAndRankHybridJobs([liJob], [officialJob], 'newest', 10);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].applyUrl, 'https://careers.acme-systems.in/jobs/sde-101');
});
