import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BYTERIDGE_ORG_ID,
  BYTERIDGE_SUBDOMAIN,
  buildTurboHireJobUrl,
  extractJobPostingJsonLd,
  fetchTurboHirePortalJobs,
  formatTurboHireEmploymentType,
  formatTurboHireExperience,
  formatTurboHireSalary,
  mapTurboHireJobToCandidate,
  parseTurboHireLocations,
  parseTurboHirePortalUrl,
  type TurboHireApiJob,
  type TurboHirePortal,
} from '../src/services/ingestion/adapters/turbohire.js';
import { deduplicateJobs } from '../src/services/ingestion/dedup.js';
import { supportedSource } from '../src/services/ingestion/runner.js';
import { isApprovedPublicFeedUrl } from '../src/services/ingestion/urlVerifier.js';
import { validateAndNormalizeJob } from '../src/services/ingestion/validator.js';

const MOCK_PORTAL: TurboHirePortal = {
  orgId: BYTERIDGE_ORG_ID,
  subdomain: BYTERIDGE_SUBDOMAIN,
  companyName: 'Byteridge Software Private Limited',
  portalUrl: `https://byteridge.turbohire.co/dashboardv2?orgId=${BYTERIDGE_ORG_ID}&type=0`,
  enabled: true,
  pageType: '0',
  discoveredAt: '2026-12-27T00:00:00.000Z',
};

test('parseTurboHirePortalUrl parses dashboard URL, careerpage URL, and bare UUID', () => {
  assert.deepEqual(
    parseTurboHirePortalUrl(`https://byteridge.turbohire.co/dashboardv2?orgId=${BYTERIDGE_ORG_ID}&type=0`),
    { orgId: BYTERIDGE_ORG_ID, subdomain: 'byteridge', pageType: '0' },
  );
  assert.deepEqual(
    parseTurboHirePortalUrl(`https://acme.turbohire.co/careerpage/${BYTERIDGE_ORG_ID}`),
    { orgId: BYTERIDGE_ORG_ID, subdomain: 'acme', pageType: '0' },
  );
  assert.deepEqual(parseTurboHirePortalUrl(BYTERIDGE_ORG_ID), {
    orgId: BYTERIDGE_ORG_ID,
    pageType: '0',
  });
  assert.equal(parseTurboHirePortalUrl('https://evil.example.com/dashboardv2?orgId=123'), null);
});

test('isApprovedPublicFeedUrl validates TurboHire public job URLs and rejects invalid hosts', () => {
  assert.equal(
    isApprovedPublicFeedUrl(
      'turbohire',
      'https://byteridge.turbohire.co/job/publicjobs/OMaaK6bKJGP76%2FRu1HsCq1bYjMQtZbC_UXSY5vRGUR_d7FaGcxUFdt9u7YSA42RX',
    ),
    true,
  );
  assert.equal(
    isApprovedPublicFeedUrl('turbohire', `https://acme.turbohire.co/dashboardv2?orgId=${BYTERIDGE_ORG_ID}`),
    true,
  );
  assert.equal(isApprovedPublicFeedUrl('turbohire', 'https://evil.com/job/publicjobs/abc'), false);
  assert.equal(isApprovedPublicFeedUrl('turbohire', 'http://byteridge.turbohire.co/job/publicjobs/abc'), false);
  assert.equal(isApprovedPublicFeedUrl('turbohire', 'https://turbohire.co/job/publicjobs/abc'), false);
  assert.equal(supportedSource('turbohire'), true);
});

test('field parsers normalize locations, employment type, experience, salary, and JSON-LD', () => {
  assert.deepEqual(
    parseTurboHireLocations('[{"Address":"Hyderabad, Telangana, India","PlaceId":"abc"}]'),
    { location: 'Hyderabad, Telangana, India', remote: false },
  );
  assert.deepEqual(
    parseTurboHireLocations('[{"Address":"Remote Job","PlaceId":null},{"Address":"India","PlaceId":"xyz"}]'),
    { location: 'Remote Job; India', remote: true },
  );
  assert.equal(formatTurboHireEmploymentType('INTERN', '', null), 'Internship');
  assert.equal(formatTurboHireEmploymentType('UNSPECIFIED', 'FULL_TIME', null), 'Full-time');
  assert.equal(formatTurboHireExperience({ Min: 2, Max: 5 }, undefined, 'Engineer'), '2-5 yrs');
  assert.equal(formatTurboHireExperience(null, undefined, 'Software Engineer - Freshers'), 'Fresher / Entry-level');
  assert.equal(
    formatTurboHireSalary({ MinCTC: 800000, MaxCTC: 1200000, Currency: 'INR', IsHidden: false }),
    'INR 800000 - 1200000',
  );
  assert.equal(formatTurboHireSalary({ MinCTC: 800000, MaxCTC: 1200000, Currency: 'INR', IsHidden: true }), null);

  const html = `<html><head>
    <script type="application/ld+json">$GOOGLE_LD</script>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"SDE","description":"Build &amp; ship APIs","employmentType":"FULL_TIME","skills":["TypeScript","Node.js"]}</script>
  </head></html>`;
  const ld = extractJobPostingJsonLd(html);
  assert.equal(ld?.description, 'Build &amp; ship APIs');
  assert.deepEqual(ld?.skills, ['TypeScript', 'Node.js']);
});

test('mapTurboHireJobToCandidate + validator + deduplication collapse duplicates and strip PII', () => {
  const apiJob: TurboHireApiJob & { CreatedByEmail?: string; CreatedByName?: string } = {
    JobId: '277127ec-ac67-4804-b5e3-7e8d31cea8ed',
    JobIdObfuscated: 'OBF_TOKEN_1',
    JobCode: 'BSPL-21577',
    JobTitle: 'Software Development Engineer - Freshers',
    PublishedDate: '2026-12-23T01:55:48.665Z',
    ExpiryDates: { CAREERPAGE: '2027-02-28T18:29:00.000Z' },
    Location: '[{"Address":"Hyderabad, Telangana, India"}]',
    Type: 'FULL_TIME',
    Skills: ['java', 'python'],
    ShowClientName: true,
    ClientName: 'Byteridge Software Private Limited',
    JobDescV2: '<p>Short desc</p>',
    CreatedByEmail: 'recruiter@example.com',
    CreatedByName: 'Private Name',
  };

  const cand = mapTurboHireJobToCandidate(apiJob, MOCK_PORTAL, {
    description: 'Full &amp; complete job description for freshers.',
    skills: ['python', 'DSA'],
  });

  assert.equal(cand.companyName, 'Byteridge Software Private Limited');
  assert.equal(cand.externalId, apiJob.JobId);
  assert.equal(cand.applyUrl, buildTurboHireJobUrl('byteridge', apiJob, BYTERIDGE_ORG_ID));
  assert.equal(cand.descriptionText, 'Full & complete job description for freshers.');
  assert.deepEqual(cand.skills, ['java', 'python', 'DSA']);
  assert.equal(JSON.stringify(cand).includes('recruiter@example.com'), false);
  assert.equal(JSON.stringify(cand).includes('Private Name'), false);

  const norm1 = validateAndNormalizeJob(cand);
  const norm2 = validateAndNormalizeJob({ ...cand, applyUrl: `${cand.applyUrl}?ref=dup` });
  assert.ok(norm1 && norm2);
  const deduped = deduplicateJobs([norm1, norm2]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].sources.length, 2);
});

test('fetchTurboHirePortalJobs handles pagination and stops on existing IDs in incremental mode', async () => {
  const pagesCalled: number[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/token/noauth')) {
      return new Response(JSON.stringify({ access_token: 'test-token' }), { status: 200 });
    }
    if (url.includes('/api/careerpagev2/jobids')) {
      const body = JSON.parse(String(init?.body || '{}')) as { Skip: number; Top: number };
      pagesCalled.push(body.Skip);
      if (body.Skip === 0) {
        return new Response(JSON.stringify({ JobIds: ['id-1', 'id-2'], TotalCount: 4 }), { status: 200 });
      }
      return new Response(JSON.stringify({ JobIds: ['id-3', 'id-4'], TotalCount: 4 }), { status: 200 });
    }
    if (url.includes('/api/careerpagev2/publicjobsbyids')) {
      const body = JSON.parse(String(init?.body || '{}')) as { JobIds: string[] };
      return new Response(
        JSON.stringify({
          Total: body.JobIds.length,
          Result: body.JobIds.map((id) => ({
            JobId: id,
            JobIdObfuscated: `obf-${id}`,
            JobTitle: `Engineer ${id}`,
            Location: '[{"Address":"Hyderabad, India"}]',
            OrgDetails: { OrgName: 'Byteridge Software Private Limited' },
            JobDescV2: `<p>Desc ${id}</p>`,
          })),
        }),
        { status: 200 },
      );
    }
    return new Response('<html></html>', { status: 200 });
  };

  // Full pagination across 2 pages (4 jobs)
  const full = await fetchTurboHirePortalJobs(MOCK_PORTAL, {
    mode: 'full',
    pageSize: 2,
    enrichDescriptions: false,
    throttleMs: 0,
    detailThrottleMs: 0,
    fetchFn: fakeFetch,
  });
  assert.deepEqual(pagesCalled, [0, 2]);
  assert.equal(full.pagesFetched, 2);
  assert.equal(full.jobs.length, 4);
  assert.equal(full.duplicatesStopped, false);

  // Incremental stops immediately when id-2 is already seen
  pagesCalled.length = 0;
  const inc = await fetchTurboHirePortalJobs(MOCK_PORTAL, {
    mode: 'incremental',
    existingIds: new Set(['id-2']),
    pageSize: 2,
    enrichDescriptions: false,
    throttleMs: 0,
    detailThrottleMs: 0,
    fetchFn: fakeFetch,
  });
  assert.deepEqual(pagesCalled, [0]);
  assert.equal(inc.duplicatesStopped, true);
  assert.equal(inc.jobs.length, 1);
  assert.equal(inc.jobs[0].externalId, 'id-1');
});
