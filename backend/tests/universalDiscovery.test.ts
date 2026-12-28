import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { classifyVacancyFromSignals, isVerificationStale } from '../src/services/ingestion/activeVacancyVerifier.js';
import {
  extractExactLinkedInJob,
  isSafePublicFetchUrl,
  resolveUniversalDestination,
} from '../src/services/ingestion/universalResolver.js';
import { PersistentDiscoveryQueue } from '../src/services/ingestion/discoveryQueue.js';

test('ActiveVacancyVerifier differentiates all key lifecycle states accurately', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');

  assert.equal(
    classifyVacancyFromSignals({ sourceId: 'hiredoor', nowMs: now }).state,
    'restricted_source',
  );
  assert.equal(
    classifyVacancyFromSignals({ sourceId: 'greenhouse', expiresAt: '2026-12-20T00:00:00Z', nowMs: now }).state,
    'verified_closed',
  );
  assert.equal(
    classifyVacancyFromSignals({ sourceId: 'greenhouse', ambiguousMatch: true, nowMs: now }).state,
    'ambiguous_match',
  );
  assert.equal(
    classifyVacancyFromSignals({
      sourceId: 'greenhouse',
      presentInCompleteAtsFeed: true,
      feedWasComplete: true,
      applyUrl: 'https://job-boards.greenhouse.io/stripe/jobs/12345',
      nowMs: now,
    }).state,
    'verified_active',
  );
  assert.equal(
    classifyVacancyFromSignals({ sourceId: 'greenhouse', presentInCompleteAtsFeed: false, feedWasComplete: true, nowMs: now }).state,
    'verified_closed',
  );
  // HTTP 403/429/503 must NEVER falsely mark expired
  for (const status of [403, 429, 500, 503, 0]) {
    assert.equal(
      classifyVacancyFromSignals({ sourceId: 'greenhouse', httpStatus: status, nowMs: now }).state,
      'temporarily_unavailable',
    );
  }
  assert.equal(
    classifyVacancyFromSignals({ sourceId: 'greenhouse', httpStatus: 410, nowMs: now }).state,
    'verified_closed',
  );
  // Soft 404 detection
  assert.equal(
    classifyVacancyFromSignals({
      sourceId: 'greenhouse',
      httpStatus: 200,
      bodyText: 'Sorry, this position has been filled and is no longer accepting applications.',
      nowMs: now,
    }).state,
    'verified_closed',
  );
  // Redirect to generic career page must be unresolved, not verified_active
  assert.equal(
    classifyVacancyFromSignals({
      sourceId: 'greenhouse',
      httpStatus: 200,
      finalUrl: 'https://stripe.com/careers',
      nowMs: now,
    }).state,
    'unresolved',
  );
  // HTTP 200 alone without authoritative evidence stays verification_pending
  assert.equal(
    classifyVacancyFromSignals({
      sourceId: 'greenhouse',
      httpStatus: 200,
      finalUrl: 'https://stripe.com/jobs/search?gh_jid=8358823',
      nowMs: now,
    }).state,
    'verification_pending',
  );
  assert.equal(isVerificationStale('2026-12-01T00:00:00Z', now), true);
  assert.equal(isVerificationStale('2026-12-27T00:00:00Z', now), false);
});

test('UniversalApplicationUrlResolver prioritizes official > ATS > exact LinkedIn > listing', () => {
  const emp = resolveUniversalDestination({
    officialEmployerUrl: 'https://www.rubrik.com/company/careers/departments/job.8345283?gh_jid=8345283',
    atsUrl: 'https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111',
    linkedinUrl: 'https://www.linkedin.com/jobs/view/4123456789',
    originalSourceUrl: 'https://devsunite.com/jobs/rubrik-pm-intern',
  });
  assert.equal(emp.destinationType, 'official_direct_apply');

  const ats = resolveUniversalDestination({
    atsUrl: 'https://jobs.lever.co/palantir/0a838e66-1ab0-4fc4-b4d3-4671c0352278',
    linkedinUrl: 'https://www.linkedin.com/jobs/view/4123456789',
    originalSourceUrl: 'https://devsunite.com/jobs/palantir-ng',
  });
  assert.equal(ats.destinationType, 'official_ats_apply');
  assert.equal(ats.selectedUrl, 'https://jobs.lever.co/palantir/0a838e66-1ab0-4fc4-b4d3-4671c0352278/apply');

  const li = resolveUniversalDestination({
    linkedinUrl: 'https://www.linkedin.com/jobs/view/software-engineer-4123456789',
    originalSourceUrl: 'https://devsunite.com/jobs/x',
  });
  assert.equal(li.destinationType, 'linkedin_exact_job');
  assert.equal(li.selectedUrl, 'https://www.linkedin.com/jobs/view/4123456789');

  // Generic LinkedIn search MUST be rejected
  assert.equal(extractExactLinkedInJob('https://www.linkedin.com/jobs/search/?keywords=react'), null);

  // SSRF targets MUST be rejected
  assert.equal(isSafePublicFetchUrl('http://127.0.0.1:8080/admin'), false);
  assert.equal(isSafePublicFetchUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafePublicFetchUrl('http://localhost/jobs'), false);
  assert.equal(isSafePublicFetchUrl('https://user:pass@stripe.com/jobs/1'), false);
  assert.equal(isSafePublicFetchUrl('https://stripe.com/jobs/search?gh_jid=8358823'), true);
});

test('PersistentDiscoveryQueue handles positive/negative cache, cooldowns, and retry backoff', () => {
  const q = new PersistentDiscoveryQueue(null);
  const t0 = Date.parse('2026-12-28T12:00:00Z');

  // Positive cache hit & expiry
  q.setPositiveCache('company:stripe', 'https://stripe.com', 60_000, t0);
  assert.deepEqual(q.getCached('company:stripe', t0 + 10_000), {
    hit: true,
    value: 'https://stripe.com',
    negative: false,
  });
  assert.deepEqual(q.getCached('company:stripe', t0 + 70_000), { hit: false });

  // Domain cooldown
  q.setDomainCooldown('workday:disney:wd5:disneycareer', 15 * 60_000, t0);
  assert.equal(q.isDomainCoolingDown('workday:disney:wd5:disneycareer', t0 + 60_000), true);
  assert.equal(q.isDomainCoolingDown('workday:disney:wd5:disneycareer', t0 + 16 * 60_000), false);

  // Enqueue, retry backoff, and exhaustion -> negative cache
  q.enqueue('logo:unknown-co', 'company_logo', { companyName: 'Unknown Co', maxAttempts: 2, nowMs: t0 });
  assert.equal(q.dueItems(10, t0).length, 1);

  const r1 = q.scheduleRetry('logo:unknown-co', 'HTTP 404', t0);
  assert.equal(r1?.status, 'pending');
  assert.equal(r1?.attempts, 1);
  assert.equal(q.dueItems(10, t0 + 1000).length, 0);

  const r2 = q.scheduleRetry('logo:unknown-co', 'HTTP 404', t0 + 20 * 60_000);
  assert.equal(r2?.status, 'exhausted');
  assert.deepEqual(q.getCached('logo:unknown-co', t0 + 21 * 60_000), {
    hit: true,
    value: null,
    negative: true,
  });

  // Resolve updates both queue & positive cache
  q.enqueue('domain:acme', 'company_domain', { companyName: 'Acme', nowMs: t0 });
  q.markResolved('domain:acme', 'https://acme.com', t0);
  assert.equal(q.stats(t0).resolved, 1);
  assert.deepEqual(q.getCached('domain:acme', t0 + 1000), {
    hit: true,
    value: 'https://acme.com',
    negative: false,
  });
});

test('PersistentDiscoveryQueue survives disk restart and reloads cache, cooldowns, and queue', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mv-dq-'));
  const file = path.join(dir, 'queue.json');
  const t0 = Date.parse('2026-12-28T12:00:00Z');
  try {
    const q1 = new PersistentDiscoveryQueue(file);
    q1.setPositiveCache('company:render', 'https://render.com', 600_000, t0);
    q1.setNegativeCache('company:missing', 600_000, t0);
    q1.setDomainCooldown('workday:disney:wd5:disneycareer', 900_000, t0);
    q1.enqueue('logo:harvey', 'company_logo', { companyName: 'Harvey', nowMs: t0 });
    q1.flush();

    // Simulate process restart with a fresh instance reading the persisted file
    const q2 = new PersistentDiscoveryQueue(file);
    assert.deepEqual(q2.getCached('company:render', t0 + 1000), {
      hit: true,
      value: 'https://render.com',
      negative: false,
    });
    assert.deepEqual(q2.getCached('company:missing', t0 + 1000), {
      hit: true,
      value: null,
      negative: true,
    });
    assert.equal(q2.isDomainCoolingDown('workday:disney:wd5:disneycareer', t0 + 1000), true);
    assert.equal(q2.dueItems(10, t0 + 1000).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
