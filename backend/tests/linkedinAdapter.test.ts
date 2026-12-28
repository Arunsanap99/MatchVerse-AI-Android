import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkLinkedInAuthorization,
  extractLinkedInJobId,
  parseLinkedInJobCards,
  runLinkedInDiscovery,
} from '../src/services/ingestion/linkedinAdapter.js';

test('blocks live LinkedIn collection when written authorization flags are missing', async () => {
  const prevVerified = process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED;
  const prevScope = process.env.LINKEDIN_ALLOWED_SCOPE;
  delete process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED;
  delete process.env.LINKEDIN_ALLOWED_SCOPE;

  try {
    const auth = checkLinkedInAuthorization();
    assert.equal(auth.authorized, false);
    assert.ok(auth.missingRequirements.includes('LINKEDIN_WRITTEN_PERMISSION_VERIFIED=true'));
    assert.ok(auth.missingRequirements.includes('LINKEDIN_ALLOWED_SCOPE'));

    const res = await runLinkedInDiscovery({ keywords: 'Software Engineer', location: 'India' });
    assert.equal(res.authorized, false);
    assert.equal(res.blocked, true);
    assert.equal(res.blockerReason, 'missing_written_authorization_config');
    assert.equal(res.discovered, 0);
  } finally {
    if (prevVerified !== undefined) process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED = prevVerified;
    if (prevScope !== undefined) process.env.LINKEDIN_ALLOWED_SCOPE = prevScope;
  }
});

test('parses, deduplicates, and classifies LinkedIn job cards accurately', () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);
  const parsed = parseLinkedInJobCards(
    [
      {
        externalId: 'urn:li:jobPosting:101',
        title: 'Software Engineer Intern (Remote)',
        companyName: 'Zscaler',
        location: 'Bengaluru, India',
        postedRaw: '2d ago',
        href: 'https://www.linkedin.com/jobs/view/101?trackingId=abc',
      },
      // Duplicate externalId
      {
        externalId: 'urn:li:jobPosting:101',
        title: 'Software Engineer Intern (Remote)',
        companyName: 'Zscaler',
        location: 'Bengaluru, India',
        postedRaw: '2d ago',
      },
      // Invalid / login prompt
      {
        title: 'Sign in to view more jobs',
        companyName: 'LinkedIn',
      },
    ],
    now,
  );

  assert.equal(parsed.valid.length, 1);
  assert.equal(parsed.rejected, 1);
  assert.equal(parsed.valid[0].experienceLevel, 'internship');
  assert.equal(parsed.valid[0].workMode, 'remote');
  assert.equal(parsed.valid[0].employmentType, 'internship');
  assert.equal(parsed.valid[0].sourceUrl, 'https://www.linkedin.com/jobs/view/101');
  assert.equal(parsed.valid[0].postedAt, new Date(now - 2 * 86_400_000).toISOString());
});

test('rejects expired written permission date', () => {
  const prevV = process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED;
  const prevS = process.env.LINKEDIN_ALLOWED_SCOPE;
  const prevE = process.env.LINKEDIN_PERMISSION_EXPIRES_AT;
  process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED = 'true';
  process.env.LINKEDIN_ALLOWED_SCOPE = 'public_search';
  process.env.LINKEDIN_PERMISSION_EXPIRES_AT = '2020-01-01T00:00:00Z';

  try {
    const auth = checkLinkedInAuthorization();
    assert.equal(auth.authorized, false);
    assert.ok(auth.missingRequirements.some((r) => r.includes('expired')));
  } finally {
    if (prevV === undefined) delete process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED;
    else process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED = prevV;
    if (prevS === undefined) delete process.env.LINKEDIN_ALLOWED_SCOPE;
    else process.env.LINKEDIN_ALLOWED_SCOPE = prevS;
    if (prevE === undefined) delete process.env.LINKEDIN_PERMISSION_EXPIRES_AT;
    else process.env.LINKEDIN_PERMISSION_EXPIRES_AT = prevE;
  }
});

test('extractLinkedInJobId parses URNs, canonical view URLs, slugged URLs, and query IDs', () => {
  assert.equal(extractLinkedInJobId('urn:li:jobPosting:4123456789'), '4123456789');
  assert.equal(
    extractLinkedInJobId('https://www.linkedin.com/jobs/view/software-engineer-4123456789?trk=public'),
    '4123456789',
  );
  assert.equal(
    extractLinkedInJobId('https://www.linkedin.com/jobs/search/?keywords=node&currentJobId=4987654321'),
    '4987654321',
  );
  assert.equal(extractLinkedInJobId('https://www.linkedin.com/jobs/search/?keywords=node'), null);
  assert.equal(extractLinkedInJobId('https://example.com/jobs/view/4123456789'), null);

  const parsed = parseLinkedInJobCards([
    {
      title: 'Backend Engineer',
      companyName: 'Acme Corp',
      location: 'Bengaluru, India',
      href: 'https://www.linkedin.com/jobs/view/backend-engineer-4123456789?trackingId=xyz',
    },
  ]);
  assert.equal(parsed.valid.length, 1);
  assert.equal(parsed.valid[0].externalId, 'urn:li:jobPosting:4123456789');
  assert.equal(parsed.valid[0].sourceUrl, 'https://www.linkedin.com/jobs/view/4123456789');
});
