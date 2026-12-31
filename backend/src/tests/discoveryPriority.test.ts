import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allocateDiscoverySlots,
  buildWeightedRotation,
  classifyDiscoverySegment,
  classifySourcePriorityTier,
  INDIAN_TECH_ROLE_TRACKS,
  sortSourcesByDiscoveryPriority,
} from '../services/ingestion/discoveryPriority.js';
import { applyDiscoveryPriorityMix, mergeAndRankHybridJobs } from '../services/catalog/feedRanking.js';
import { PAN_INDIA_ROTATION_RING } from '../services/ingestion/adapters/panIndiaDiscovery.js';

describe('discoveryPriority (80 / 10 / 10)', () => {
  it('allocates exact 80/10/10 slots', () => {
    assert.deepEqual(allocateDiscoverySlots(50), {
      indian_tech: 40,
      indian_non_tech: 5,
      intl_remote_eligible: 5,
    });
    assert.deepEqual(allocateDiscoverySlots(20), {
      indian_tech: 16,
      indian_non_tech: 2,
      intl_remote_eligible: 2,
    });
    assert.deepEqual(allocateDiscoverySlots(10), {
      indian_tech: 8,
      indian_non_tech: 1,
      intl_remote_eligible: 1,
    });
  });

  it('covers all 14 required Indian tech tracks plus freshers & internships', () => {
    const ids = INDIAN_TECH_ROLE_TRACKS.map((t) => t.id);
    for (const required of [
      'software_dev',
      'full_stack',
      'mern',
      'java',
      'python',
      'ai_ml',
      'data_science',
      'cybersecurity',
      'cloud',
      'devops',
      'qa',
      'android',
      'ui_ux',
      'it_support',
      'fresher_intern',
    ]) {
      assert.ok(ids.includes(required), `missing track ${required}`);
    }
  });

  it('builds exact 16:2:2 weighted rotation ring in panIndiaDiscovery', () => {
    assert.equal(PAN_INDIA_ROTATION_RING.length, 20);
    const counts = { indian_tech: 0, indian_non_tech: 0, intl_remote_eligible: 0 };
    for (const c of PAN_INDIA_ROTATION_RING) counts[c.segment] += 1;
    assert.deepEqual(counts, { indian_tech: 16, indian_non_tech: 2, intl_remote_eligible: 2 });

    const ring = buildWeightedRotation(['t1', 't2'], ['n1'], ['r1']);
    assert.equal(ring.filter((x) => x.startsWith('t')).length, 16);
    assert.equal(ring.filter((x) => x === 'n1').length, 2);
    assert.equal(ring.filter((x) => x === 'r1').length, 2);
  });

  it('classifies Indian tech, Indian non-tech, India-eligible intl remote, and country-locked foreign jobs', () => {
    assert.equal(classifyDiscoverySegment({ title: 'MERN Stack Developer', location: 'Pune, India', country: 'IN' }), 'indian_tech');
    assert.equal(classifyDiscoverySegment({ title: 'Cybersecurity Analyst', location: 'Indore, Madhya Pradesh', country: 'IN' }), 'indian_tech');
    assert.equal(classifyDiscoverySegment({ title: 'Software Engineer Intern', location: 'Kochi, India', country: 'IN' }), 'indian_tech');
    assert.equal(classifyDiscoverySegment({ title: 'HR Executive', location: 'Mumbai, India', country: 'IN' }), 'indian_non_tech');
    assert.equal(classifyDiscoverySegment({ title: 'Civil Engineer', location: 'Jaipur, India', country: 'IN' }), 'indian_non_tech');
    assert.equal(classifyDiscoverySegment({ title: 'Senior Python Engineer', location: 'Remote - Worldwide', remote: true }), 'intl_remote_eligible');
    assert.equal(classifyDiscoverySegment({ title: 'Backend Engineer', location: 'Remote, US only', country: 'US', remote: true }), 'other');
    assert.equal(classifyDiscoverySegment({ title: 'Cashier', location: 'Stockholm, Sweden', country: 'SE', remote: false }), 'other');
  });

  it('interleaves source scheduling with Indian tech priority and regional boards last', () => {
    assert.equal(classifySourcePriorityTier('pan_india_discovery'), 'indian_tech');
    assert.equal(classifySourcePriorityTier('remotive'), 'intl_remote');
    assert.equal(classifySourcePriorityTier('jobtech_sweden'), 'regional_non_india');

    const ordered = sortSourcesByDiscoveryPriority([
      { id: 'jobtech_sweden', last_scan_at: null },
      { id: 'remotive', last_scan_at: null },
      ...Array.from({ length: 12 }, (_, i) => ({ id: `greenhouse_co${i}`, last_scan_at: null })),
      { id: 'pan_india_discovery', last_scan_at: null },
    ]);
    assert.equal(ordered.slice(0, 9).every((id) => classifySourcePriorityTier(id) === 'indian_tech'), true);
    assert.equal(ordered[9], 'remotive');
    assert.equal(ordered[ordered.length - 1], 'jobtech_sweden');
  });

  it('enforces 80/10/10 mix on default Home feed and respects freshness window', () => {
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const tech = Array.from({ length: 30 }, (_, i) => ({
      id: `tech-${i}`,
      title: `Full Stack Developer ${i}`,
      companyName: `Startup${i}`,
      location: 'Bengaluru, India',
      country: 'IN',
      source: `src_${i % 5}`,
      postedAt: nowIso,
      applyUrl: `https://careers.acme-tech-${i}.in/jobs/${i}`,
    }));
    const nonTech = Array.from({ length: 10 }, (_, i) => ({
      id: `nt-${i}`,
      title: `Sales Executive ${i}`,
      companyName: `Corp${i}`,
      location: 'Mumbai, India',
      country: 'IN',
      source: `nt_${i}`,
      postedAt: nowIso,
      applyUrl: `https://careers.acme-nt-${i}.in/jobs/${i}`,
    }));
    const intl = Array.from({ length: 10 }, (_, i) => ({
      id: `intl-${i}`,
      title: `DevOps Engineer ${i}`,
      companyName: `Global${i}`,
      location: 'Remote - Worldwide',
      remote: true,
      source: `intl_${i}`,
      postedAt: nowIso,
      applyUrl: `https://careers.global-${i}.io/jobs/${i}`,
    }));
    const expired = {
      id: 'old-1',
      title: 'Java Developer',
      companyName: 'OldCo',
      location: 'Pune, India',
      country: 'IN',
      source: 'old',
      postedAt: staleIso,
      applyUrl: 'https://careers.oldco.in/jobs/1',
    };

    const out = applyDiscoveryPriorityMix([...tech, ...nonTech, ...intl], 20);
    assert.equal(out.filter((x) => classifyDiscoverySegment(x) === 'indian_tech').length, 16);
    assert.equal(out.filter((x) => classifyDiscoverySegment(x) === 'indian_non_tech').length, 2);
    assert.equal(out.filter((x) => classifyDiscoverySegment(x) === 'intl_remote_eligible').length, 2);

    const ranked = mergeAndRankHybridJobs([...tech, expired], [...nonTech, ...intl], 'newest', 20, {
      indiaFirst: true,
      balanceSources: true,
      applyPriorityMix: true,
    });
    assert.equal(ranked.length, 20);
    assert.equal(ranked.some((x) => x.id === 'old-1'), false);
    assert.equal(ranked.filter((x) => classifyDiscoverySegment(x) === 'indian_tech').length, 16);
    assert.equal(ranked.filter((x) => classifyDiscoverySegment(x) === 'indian_non_tech').length, 2);
    assert.equal(ranked.filter((x) => classifyDiscoverySegment(x) === 'intl_remote_eligible').length, 2);
  });
});
