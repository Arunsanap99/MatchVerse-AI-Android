import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EXPANDED_NEW_ATS_BOARDS,
  EXPANDED_NEW_ATS_IDS,
  fetchGupyBoard,
  fetchHomerunBoard,
  fetchJobScoreBoard,
  fetchJoinComBoard,
  fetchOracleCloudBoard,
  fetchSoftgardenBoard,
  fetchSuccessFactorsBoard,
  isApprovedExpandedAtsUrl,
} from '../src/services/ingestion/adapters/expandedAts.js';
import { supportedSource } from '../src/services/ingestion/runner.js';
import { MASTER_SOURCE_CATALOG } from '../src/services/ingestion/sourceCatalog.js';
import { boards, isApprovedPublicFeedUrl } from '../src/services/ingestion/urlVerifier.js';

test('preserves all 261 existing boards and registers all 8 new ATS sources in catalog and runner', () => {
  assert.ok(boards.length >= 261);
  assert.equal(new Set(boards.map(([type, tenant]) => type + "/" + tenant.toLowerCase())).size, boards.length);
  for (const id of EXPANDED_NEW_ATS_IDS) {
    assert.equal(supportedSource(id), true, `${id} should be supported in runner`);
    const entry = MASTER_SOURCE_CATALOG.find((s) => s.id === id);
    assert.ok(entry, `${id} should exist in MASTER_SOURCE_CATALOG`);
    assert.equal(entry.integrationStatus, 'implemented_verified');
  }
  assert.equal(EXPANDED_NEW_ATS_BOARDS.length, 21);
});

test('isApprovedExpandedAtsUrl enforces strict HTTPS tenant hosts and canonical paths', () => {
  assert.equal(
    isApprovedPublicFeedUrl('oracle_cloud', 'https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/351337'),
    true,
  );
  assert.equal(isApprovedPublicFeedUrl('oracle_cloud', 'https://evil.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1'), false);
  assert.equal(isApprovedPublicFeedUrl('successfactors', 'https://job.schindler.com/job/London-Lift-Engineer/12345/'), true);
  assert.equal(isApprovedPublicFeedUrl('successfactors', 'https://evil.example.com/job/123'), false);
  assert.equal(isApprovedPublicFeedUrl('jobscore', 'https://careers.jobscore.com/careers/ptp/jobs/se-abc'), true);
  assert.equal(isApprovedPublicFeedUrl('jobscore', 'https://careers.jobscore.com/careers/unknown/jobs/se-abc'), false);
  assert.equal(isApprovedPublicFeedUrl('homerun', 'https://programa.homerun.co/product-designer'), true);
  assert.equal(isApprovedPublicFeedUrl('gupy', 'https://localiza.gupy.io/jobs/12920402'), true);
  assert.equal(isApprovedPublicFeedUrl('softgarden', 'https://softgarden.career.softgarden.de/jobs/63710444/role/'), true);
  assert.equal(isApprovedPublicFeedUrl('join_com', 'https://join.com/companies/vestlane/12345-role'), true);
  assert.equal(isApprovedPublicFeedUrl('factorial', 'https://careers.factorial.com/job_posting/dev-123'), true);
  assert.equal(isApprovedPublicFeedUrl('factorial', 'http://careers.factorial.com/job_posting/dev-123'), false);
});

test('fetchOracleCloudBoard paginates and enriches detail descriptions', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u.includes('recruitingCEJobRequisitions')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              TotalJobsCount: 1,
              requisitionList: [
                {
                  Id: '1001',
                  Title: 'Software Engineer',
                  PrimaryLocation: 'Bengaluru, India',
                  PrimaryLocationCountry: 'IN',
                  PostedDate: '2026-12-20',
                },
              ],
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        ExternalDescriptionStr: '<p>Build distributed systems</p>',
        ExternalQualificationsStr: '<p>BS CS</p>',
        WorkplaceType: 'Remote',
      }),
      { status: 200 },
    );
  };
  const jobs = await fetchOracleCloudBoard('eeho.fa.us2.oraclecloud.com:CX_1', 'Oracle', {
    maxJobs: 5,
    enrichDetails: 1,
    fetchFn: fakeFetch,
  });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].remote, true);
  assert.match(jobs[0].descriptionText || '', /Build distributed systems/);
  assert.equal(
    jobs[0].applyUrl,
    'https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1001',
  );
});

test('fetchSuccessFactorsBoard, JobScore, Homerun, Gupy, Softgarden, and Join.com parse feeds cleanly', async () => {
  const sfJobs = await fetchSuccessFactorsBoard('job.schindler.com', 'Schindler', {
    fetchFn: async () =>
      new Response(
        `<rss><channel><item><title>Software Engineer (Pune, IN)</title><link>https://job.schindler.com/job/123?src=x</link><guid>123</guid><description><![CDATA[<p>Build IoT</p>]]></description></item></channel></rss>`,
      ),
  });
  assert.equal(sfJobs.length, 1);
  assert.equal(sfJobs[0].title, 'Software Engineer');
  assert.equal(sfJobs[0].location, 'Pune, IN');
  assert.equal(sfJobs[0].applyUrl, 'https://job.schindler.com/job/123');

  const jsJobs = await fetchJobScoreBoard('ptp', 'PTP', {
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          company: 'PTP',
          jobs: [
            {
              id: 'abc',
              title: 'Cloud Engineer',
              detail_url: 'https://careers.jobscore.com/careers/ptp/jobs/cloud-abc?ref=rss',
              city: 'Austin',
              state: 'TX',
              country: 'US',
              remote: 'Yes',
              description: '<p>AWS role</p>',
            },
          ],
        }),
      ),
  });
  assert.equal(jsJobs[0].remote, true);
  assert.equal(jsJobs[0].applyUrl, 'https://careers.jobscore.com/careers/ptp/jobs/cloud-abc');

  const hrJobs = await fetchHomerunBoard('programa', 'Programa', {
    fetchFn: async () =>
      new Response(
        `<feed><title>Programa</title><entry><id>j1</id><title>Full Stack Dev</title><link href="https://programa.homerun.co/dev"/><description>Remote role</description></entry><entry><id>j2</id><title>Open Application</title><link href="https://programa.homerun.co/open"/></entry></feed>`,
      ),
  });
  assert.equal(hrJobs.length, 1);
  assert.equal(hrJobs[0].title, 'Full Stack Dev');

  const gupyJobs = await fetchGupyBoard('localiza', 'Localiza&Co', {
    fetchFn: async () =>
      new Response(
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
          props: {
            pageProps: {
              jobs: [
                {
                  id: 99,
                  title: 'Dev Junior',
                  type: 'vacancy_type_effective',
                  workplace: { workplaceType: 'remote', address: { city: 'BH', country: 'Brasil' } },
                },
              ],
            },
          },
        })}</script>`,
      ),
  });
  assert.equal(gupyJobs[0].applyUrl, 'https://localiza.gupy.io/jobs/99');
  assert.equal(gupyJobs[0].remote, true);

  const sgJobs = await fetchSoftgardenBoard('softgarden', undefined, {
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          dataFeedElement: [
            {
              item: {
                title: 'Backend Engineer',
                hiringOrganization: { name: 'softgarden e-recruiting GmbH' },
                identifier: { value: '77' },
                url: 'https://softgarden.career.softgarden.de/jobs/77/backend/',
                description: '<p>Java/Spring</p>',
                jobLocation: { address: { addressLocality: 'Berlin', addressCountry: 'DE' } },
              },
            },
          ],
        }),
      ),
  });
  assert.equal(sgJobs[0].location, 'Berlin, DE');

  const joinJobs = await fetchJoinComBoard('vestlane', 'Vestlane', {
    fetchFn: async (input) => {
      if (String(input).includes('/companies/')) {
        return new Response('<html>{"companyId":16963131}</html>');
      }
      return new Response(
        JSON.stringify({
          data: {
            publicJobs: {
              items: [
                {
                  id: 1,
                  idParam: '1234-swe',
                  title: 'Product Engineer',
                  workplaceType: 'REMOTE',
                  city: { cityName: 'Berlin', countryName: 'Germany' },
                  employmentType: { name: 'Full-time' },
                },
              ],
            },
          },
        }),
      );
    },
  });
  assert.equal(joinJobs[0].applyUrl, 'https://join.com/companies/vestlane/1234-swe');
  assert.equal(joinJobs[0].remote, true);
});
