import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractBalancedObject,
  extractNextFlightPayload,
  extractPublicExternalApplyFromHtml,
  findVerifiedBoardsForCompany,
  matchJobAgainstAtsList,
  normalizeCompanyIdentity,
} from '../src/services/ingestion/devsuniteResolver.js';

test('decodes Next.js __next_f payload and extracts balanced job JSON', () => {
  const payload = '1:{"job":{"id":"abc123","title":"Backend Intern","applylink":"https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111"},"other":true}';
  const html = `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
  const decoded = extractNextFlightPayload(html);
  const job = extractBalancedObject(decoded, '"job":{');
  assert.equal(job?.title, 'Backend Intern');

  const res = extractPublicExternalApplyFromHtml(html);
  assert.equal(res.strategy, 'next_flight');
  assert.equal(res.url, 'https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111/apply');
});

test('extracts permitted external ATS link embedded in description HTML', () => {
  const html = '<p>Apply at https://jobs.ashbyhq.com/openai/22222222-2222-2222-2222-222222222222 today!</p>';
  const res = extractPublicExternalApplyFromHtml(html);
  assert.equal(res.strategy, 'description_link');
  assert.equal(res.url, 'https://jobs.ashbyhq.com/openai/22222222-2222-2222-2222-222222222222/application');
});

test('never returns aggregator or devsunite links as direct apply URLs', () => {
  const html = '<script type="application/ld+json">{"@type":"JobPosting","url":"https://devsunite.com/jobs/x"}</script>';
  const res = extractPublicExternalApplyFromHtml(html);
  assert.equal(res.url, null);
  assert.equal(res.strategy, null);
});

test('normalizes company identity and matches verified ATS board postings accurately', () => {
  assert.equal(normalizeCompanyIdentity('Stripe Inc.'), 'stripe');
  assert.ok(findVerifiedBoardsForCompany('Stripe').length >= 1);

  const match = matchJobAgainstAtsList('Software Engineer, Backend', 'Bengaluru, India', [
    { title: 'Product Designer', applyUrl: 'https://jobs.lever.co/stripe/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', location: 'London' },
    { title: 'Software Engineer, Backend', applyUrl: 'https://jobs.lever.co/stripe/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', location: 'Bengaluru' },
  ]);
  assert.ok(match);
  assert.equal(match.applyUrl, 'https://jobs.lever.co/stripe/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/apply');

  // Rejects ambiguous / unrelated match
  const bad = matchJobAgainstAtsList('Data Annotation Intern Telugu', 'Hyderabad', [
    { title: 'Software Engineer', applyUrl: 'https://jobs.lever.co/stripe/cccccccc-cccc-cccc-cccc-cccccccccccc', location: 'San Francisco' },
  ]);
  assert.equal(bad, null);
});
