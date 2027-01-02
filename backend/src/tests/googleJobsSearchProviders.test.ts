import assert from 'node:assert/strict';
import test from 'node:test';

import {
  _resetGoogleJobsProvidersForTest,
  discoverGoogleJobs,
  extractBestDirectUrlFromOptions,
  getGoogleJobsProviderStatus,
  searchJobUrlWithGoogleJobs,
} from '../services/ingestion/googleJobsSearchProviders.js';

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const prev: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(vars)) {
      prev[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      await fn();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
}

test('extractBestDirectUrlFromOptions rejects aggregators, bare pages, and phone-only links and strips tracking params', () => {
  const best = extractBestDirectUrlFromOptions({
    title: 'Software Engineer',
    company_name: 'GE Vernova',
    apply_options: [
      { link: 'tel:+919876543210' },
      { link: 'https://www.indeed.com/viewjob?jk=abc123' },
      { link: 'https://careers.gevernova.com/careers' },
      { link: 'https://careers.gevernova.com/de/staff-software-engineer/job/R5062401?utm_source=google_jobs_apply&utm_medium=organic' },
    ],
  });
  assert.ok(best);
  assert.equal(best.priority, 1);
  assert.equal(best.url, 'https://careers.gevernova.com/de/staff-software-engineer/job/R5062401');
});

test(
  'discoverGoogleJobs fails over from SearchAPI 429 to SerpApi, caches results, and never exposes API keys',
  withEnv({ SEARCHAPI_API_KEY: 'secret-sa-key', SERPAPI_API_KEY: 'secret-sp-key' }, async () => {
    _resetGoogleJobsProvidersForTest();
    let calls = 0;
    const mockFetch: typeof fetch = async (url) => {
      calls += 1;
      const u = String(url);
      if (u.includes('searchapi.io')) {
        return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429 });
      }
      return new Response(
        JSON.stringify({
          jobs_results: [
            {
              title: 'Staff Software Engineer - Fullstack',
              company_name: 'GE Vernova',
              location: 'Bengaluru, India',
              description: 'Apply via careers@gevernova.com',
              apply_options: [{ link: 'https://careers.gevernova.com/job/R5062401?utm_campaign=test' }],
            },
          ],
        }),
        { status: 200 },
      );
    };

    const first = await discoverGoogleJobs({ query: 'GE Vernova Staff Software Engineer', location: 'India', fetchImpl: mockFetch });
    assert.equal(first.provider, 'serpapi');
    assert.equal(first.cached, false);
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0].applyUrl, 'https://careers.gevernova.com/job/R5062401');
    assert.equal(calls, 2);

    // Second call must hit cache (0 extra HTTP requests)
    const second = await discoverGoogleJobs({ query: 'GE Vernova Staff Software Engineer', location: 'India', fetchImpl: mockFetch });
    assert.equal(second.cached, true);
    assert.equal(calls, 2);

    const status = getGoogleJobsProviderStatus();
    assert.equal(status.searchapi.coolingDown, true);
    assert.equal(status.searchapi.lastStatus, 429);
    assert.equal(status.serpapi.available, true);
    assert.equal(status.serpapi.hitsToday, 1);

    // Ensure no API keys ever leak in status JSON
    const serialized = JSON.stringify(status);
    assert.equal(serialized.includes('secret-sa-key'), false);
    assert.equal(serialized.includes('secret-sp-key'), false);
  }),
);

test(
  'searchJobUrlWithGoogleJobs matches company and role accurately and ignores mismatched employers',
  withEnv({ SEARCHAPI_API_KEY: 'secret-sa-key', SERPAPI_API_KEY: undefined }, async () => {
    _resetGoogleJobsProvidersForTest();
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              title: 'Software Engineer',
              company_name: 'Other Corp',
              apply_options: [{ link: 'https://careers.othercorp.in/job/1' }],
            },
            {
              title: 'Backend Software Engineer',
              company_name: 'Acme India',
              apply_options: [{ link: 'https://boards.greenhouse.io/acme/jobs/777' }],
            },
          ],
        }),
        { status: 200 },
      );

    const match = await searchJobUrlWithGoogleJobs({
      companyName: 'Acme India',
      title: 'Backend Software Engineer',
      location: 'Pune, India',
      fetchImpl: mockFetch,
    });
    assert.ok(match);
    assert.equal(match.provider, 'searchapi');
    assert.equal(match.priority, 2);
    assert.equal(match.url, 'https://boards.greenhouse.io/acme/jobs/777');
  }),
);
