import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceDiscoveryCursor, chooseLatestCheckpoint, isDeadlineOpen, isResolutionCandidate, matchingOrganizationNodes, officialPostingReferences, sameEmployer } from '../src/services/ingestion/discoveryIntegrity.js';
import { computeContentHash, normalizeSupabaseCompanyToFirestore, mergeCompanyIntelligence } from '../src/services/catalog/catalogSchema.js';
import { isAggregatorListingHost } from '../src/services/ingestion/directApply.js';
import { extractExactLinkedInJob, resolveUniversalDestination } from '../src/services/ingestion/universalResolver.js';

test('canonical employer names match legal suffixes, not shared prefixes or different employers', () => {
  assert.equal(sameEmployer('Acme Robotics Pvt Ltd', 'Acme Robotics'), true);
  assert.equal(sameEmployer('Acme Robotics', 'Acme Finance'), false);
  assert.equal(sameEmployer('Acme Robotics', 'Acme Robotics Solutions'), false);
  assert.equal(sameEmployer('', ''), false);
});

test('select only exact matching Organization metadata, including nested graph', () => {
  const html = '<script type="application/ld+json">' + JSON.stringify({ '@graph': [
    { '@type': 'Organization', name: 'Acme Consulting', logo: 'https://bad.invalid/bad.png' },
    { '@type': 'Corporation', name: 'Acme Robotics Inc.', logo: 'https://acmerobotics.invalid/logo.png' },
  ] }) + '</script>';
  const matches = matchingOrganizationNodes(html, 'Acme Robotics');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].logo, 'https://acmerobotics.invalid/logo.png');
});

test('drafts without usable URLs and existing LinkedIn fallbacks remain eligible; expired/hidden records do not', () => {
  assert.equal(isResolutionCandidate({ status: 'draft', apply_url_kind: 'unavailable' }, false, false), true);
  assert.equal(isResolutionCandidate({ status: 'published', apply_url_kind: 'direct', apply_url: 'https://www.linkedin.com/jobs/view/1234567890' }, true, true), true);
  assert.equal(isResolutionCandidate({ status: 'published', apply_url_kind: 'direct', apply_url: 'https://jobs.ashbyhq.com/acme/id/application' }, false, false), false);
  assert.equal(isResolutionCandidate({ status: 'expired', apply_url_kind: 'unavailable' }, true, false), false);
  assert.equal(isResolutionCandidate({ status: 'hidden' }, true, false), false);
});

test('checkpoint retains failed item for retry and selects latest durable checkpoint', () => {
  assert.equal(advanceDiscoveryCursor('a', 'b', 'retry'), 'a');
  assert.equal(advanceDiscoveryCursor('a', 'b', 'handled'), 'b');
  const a = { updatedAt: '2026-12-28T00:00:00Z', lastCursor: 'a' };
  const b = { updatedAt: '2026-12-29T00:00:00Z', lastCursor: null };
  assert.equal(chooseLatestCheckpoint(a, b), b);
  assert.equal(chooseLatestCheckpoint(b, a), b);
});

test('explicit deadline must not be passed or invalid', () => {
  const now = Date.parse('2026-12-29T00:00:00Z');
  assert.equal(isDeadlineOpen('2026-12-30T00:00:00Z', now), true);
  assert.equal(isDeadlineOpen('2026-12-28T00:00:00Z', now), false);
  assert.equal(isDeadlineOpen('not-a-date', now), false);
  assert.equal(isDeadlineOpen(null, now), true);
});

test('LinkedIn fallback candidates come from JobPosting, not unrelated page anchors', () => {
  const html = '<a href="https://www.linkedin.com/jobs/view/9876543210">Other job</a>' +
    '<script type="application/ld+json">' + JSON.stringify({
      '@type': 'JobPosting', title: 'QA Engineer', hiringOrganization: { name: 'Acme Robotics' },
      jobLocation: { address: { addressLocality: 'Nashik', addressCountry: 'India' } },
      sameAs: ['https://www.linkedin.com/jobs/view/1234567890'], validThrough: '2027-01-31',
    }) + '</script>';
  const refs = officialPostingReferences(html, 'https://acme.invalid/careers');
  assert.equal(refs.length, 1);
  assert.deepEqual(refs[0].urls, ['https://www.linkedin.com/jobs/view/1234567890']);
  assert.equal(refs[0].location, 'Nashik India');
});

test('exact canonical LinkedIn fallback allowed, generic or credentialed links rejected, official comes first', () => {
  const linkedinUrl = 'https://www.linkedin.com/jobs/view/1234567890';
  assert.equal(extractExactLinkedInJob(linkedinUrl)?.canonicalUrl, linkedinUrl);
  assert.equal(extractExactLinkedInJob('https://www.linkedin.com/jobs/search?currentJobId=1234567890'), null);
  assert.equal(extractExactLinkedInJob('https://someone@www.linkedin.com/jobs/view/1234567890'), null);
  assert.equal(extractExactLinkedInJob('https://www.linkedin.com/jobs/view/not-a-vacancy?currentJobId=1234567890'), null);
  assert.equal(resolveUniversalDestination({ linkedinUrl }).selectedUrl, linkedinUrl);
  const atsUrl = 'https://jobs.ashbyhq.com/acme/12345678-1234-1234-1234-1234567890ab/application';
  assert.equal(resolveUniversalDestination({ atsUrl, linkedinUrl }).selectedUrl, atsUrl);
});

test('known aggregator hosts and subdomains are blocked', () => {
  for (const host of ['devsunite.com', 'jobs.devsunite.com', 'hiredoor.in', 'www.hiredoor.in', 'hiredoor.com', 'jobs.himalayas.app', 'in.linkedin.com']) {
    assert.equal(isAggregatorListingHost(host), true, host);
  }
  assert.equal(isAggregatorListingHost('acme.com'), false);
});

test('sparse company ingestion retains verified metadata and exact document UUID', () => {
  const existing = normalizeSupabaseCompanyToFirestore({
    id: 'legacy-company-id', slug: 'acme', name: 'Acme', website: 'https://acme.com', domain: 'acme.com',
    logo_url: 'https://acme.com/logo.png', description: 'Verified employer information', verified: true,
  });
  const incoming = normalizeSupabaseCompanyToFirestore({ id: 'legacy-company-id', slug: 'acme', name: 'Acme', careers_url: 'https://acme.com/careers' });
  const merged = mergeCompanyIntelligence(existing, incoming);
  assert.equal(merged.id, 'legacy-company-id');
  assert.equal(merged.website, existing.website);
  assert.equal(merged.logo_url, existing.logo_url);
  assert.equal(merged.description, existing.description);
  assert.equal(merged.careers_url, incoming.careers_url);
  assert.equal(merged.verified, true);
  assert.equal(computeContentHash(merged as unknown as Record<string, unknown>).length, 32);
});
