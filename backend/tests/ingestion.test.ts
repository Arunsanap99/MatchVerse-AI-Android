import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deduplicateJobs } from '../src/services/ingestion/dedup.js';
import { MASTER_SOURCE_CATALOG } from '../src/services/ingestion/sourceCatalog.js';
import { validateAndNormalizeJob } from '../src/services/ingestion/validator.js';

describe('Job Ingestion Validator & Deduplicator', () => {
  it('rejects noise titles, bare career URLs, scams, and expired jobs', () => {
    const now = new Date('2026-12-23T00:00:00Z');
    assert.equal(
      validateAndNormalizeJob({ sourceId: 'remotive', companyName: 'Acme', title: 'Careers', applyUrl: 'https://acme.com/jobs/1' }, now),
      null
    );
    assert.equal(
      validateAndNormalizeJob({ sourceId: 'remotive', companyName: 'Acme', title: 'Software Engineer', applyUrl: 'https://acme.com/careers' }, now),
      null
    );
    assert.equal(
      validateAndNormalizeJob(
        {
          sourceId: 'remotive',
          companyName: 'ScamCo',
          title: 'Data Entry',
          descriptionText: 'Applicants must pay a registration fee before onboarding.',
          applyUrl: 'https://scam.example/jobs/99',
        },
        now
      ),
      null
    );
    assert.equal(
      validateAndNormalizeJob(
        {
          sourceId: 'greenhouse',
          companyName: 'Acme',
          title: 'Backend Engineer',
          applyUrl: 'https://boards.greenhouse.io/acme/jobs/123',
          expiresAt: '2026-12-01T00:00:00Z',
        },
        now
      ),
      null
    );
  });

  it('merges cross-source duplicates and prefers direct ATS applyUrl', () => {
    const now = new Date('2026-12-23T00:00:00Z');
    const agg = validateAndNormalizeJob(
      {
        sourceId: 'remotive',
        externalId: 'rem-1',
        companyName: 'Acme Corp',
        title: 'Senior Node.js Engineer (Remote)',
        location: 'Remote',
        remote: true,
        applyUrl: 'https://remotive.com/remote-jobs/acme-node-1',
        skills: ['Node.js', 'TypeScript'],
      },
      now
    );
    const ats = validateAndNormalizeJob(
      {
        sourceId: 'greenhouse',
        externalId: 'acme:42',
        companyName: 'Acme Corp',
        title: 'Senior Node.js Engineer',
        location: 'Remote',
        remote: true,
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/42',
        skills: ['TypeScript', 'PostgreSQL'],
      },
      now
    );
    assert.ok(agg && ats);

    const merged = deduplicateJobs([agg, ats]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].applyUrl, 'https://boards.greenhouse.io/acme/jobs/42');
    assert.equal(merged[0].sourceId, 'greenhouse');
    assert.equal(merged[0].sources.length, 2);
    assert.deepEqual(merged[0].skills.sort(), ['Node.js', 'PostgreSQL', 'TypeScript']);
  });

  it('master source catalog has unique valid IDs and valid DB kinds', () => {
    const allowedKinds = new Set(['public_api', 'rss', 'ats', 'govt_api', 'aggregator_api', 'career_page']);
    const seen = new Set<string>();
    for (const src of MASTER_SOURCE_CATALOG) {
      assert.match(src.id, /^[a-z0-9_]+$/);
      assert.ok(!seen.has(src.id), `Duplicate source id: ${src.id}`);
      seen.add(src.id);
      assert.ok(allowedKinds.has(src.kind), `Invalid kind for ${src.id}: ${src.kind}`);
    }
    assert.ok(MASTER_SOURCE_CATALOG.length >= 120);
  });
});
