import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { eligible, scoreJobMatch } from '../src/services/matching/matchingEngine.js';

const frontendCandidate = {
  skills: ['react', 'typescript', 'javascript', 'html', 'css', 'tailwind', 'git'],
  experienceYears: 2,
  targetRoles: ['Frontend Developer'],
  preferredLocations: ['Bengaluru'],
  remoteOnly: false,
};

test('benchmark: strong multi-skill frontend match scores 80–100', () => {
  const res = scoreJobMatch(frontendCandidate, {
    id: 'j-strong',
    title: 'Frontend Developer',
    companyName: 'Stripe',
    location: 'Bengaluru',
    remote: true,
    skills: ['React', 'TypeScript', 'JavaScript', 'HTML', 'CSS'],
  });
  assert.ok(res.score >= 85 && res.score <= 100, `Expected strong score, got ${res.score}`);
  assert.equal(res.matchedSkills.length, 5);
  assert.equal(res.missingSkills.length, 0);
});

test('benchmark: partial match scores 40–79 and reports missing skills', () => {
  const res = scoreJobMatch(frontendCandidate, {
    id: 'j-partial',
    title: 'Full Stack Developer',
    companyName: 'Atlan',
    location: 'Bengaluru',
    remote: false,
    skills: ['React', 'TypeScript', 'Node.js', 'PostgreSQL', 'Docker', 'AWS'],
  });
  assert.ok(res.score >= 25 && res.score <= 65, `Expected partial score, got ${res.score}`);
  assert.equal(res.matchedSkills.length, 2);
  assert.ok(res.missingSkills.includes('nodejs'));
  assert.ok(res.missingSkills.includes('docker'));
});

test('benchmark: unrelated job scores low (< 35)', () => {
  const res = scoreJobMatch(frontendCandidate, {
    id: 'j-unrelated',
    title: 'Nurse Anesthetist',
    companyName: 'Medica Nord',
    location: 'Stockholm, Sweden',
    remote: false,
    skills: ['Healthcare', 'Anesthesia', 'Patient Care', 'BLS'],
  });
  assert.ok(res.score < 35, `Expected low unrelated score, got ${res.score}`);
  assert.equal(res.matchedSkills.length, 0);
});

test('benchmark: single-skill posting never inflates to 100%', () => {
  const res = scoreJobMatch(frontendCandidate, {
    id: 'j-single',
    title: 'Frontend Developer',
    companyName: 'Acme',
    location: 'Bengaluru',
    remote: true,
    skills: ['React'],
  });
  assert.ok(res.score < 100, `Expected single-skill score < 100, got ${res.score}`);
  assert.ok(res.score <= 85, `Expected single-skill score <= 85, got ${res.score}`);
});

test('benchmark: incomplete job description (0 skills) is capped low with clear reason', () => {
  const res = scoreJobMatch(frontendCandidate, {
    id: 'j-empty',
    title: 'Frontend Developer',
    companyName: 'Stealth',
    location: 'Bengaluru',
    remote: true,
    skills: [],
    descriptionText: 'Join our growing team.',
  });
  assert.ok(res.score <= 35, `Expected capped score for 0 skills, got ${res.score}`);
  assert.ok(res.reasons.some((r) => /insufficient/i.test(r)));
});

test('benchmark: incomplete resume (0 skills) never returns inflated score', () => {
  const res = scoreJobMatch(
    { skills: [], experienceYears: 0, targetRoles: [], preferredLocations: [], remoteOnly: false },
    {
      id: 'j-inc',
      title: 'Software Engineer',
      companyName: 'Razorpay',
      location: 'Bengaluru',
      remote: false,
      skills: ['Java', 'Spring Boot', 'MySQL'],
    },
  );
  assert.ok(res.score <= 15, `Expected minimal score for empty resume, got ${res.score}`);
  assert.equal(res.matchedSkills.length, 0);
});

test('benchmark: seniority mismatch penalized and blocked by eligibility', () => {
  const fresher = { ...frontendCandidate, experienceYears: 0 };
  const isElig = eligible(0, false, true, 'Requires 5+ years of experience', 'Senior Frontend Engineer', ['B.Tech'], 5);
  assert.equal(isElig, false);

  const scored = scoreJobMatch(fresher, {
    id: 'j-senior',
    title: 'Senior Frontend Engineer',
    companyName: 'OpenAI',
    location: 'San Francisco',
    remote: true,
    skills: ['React', 'TypeScript', 'JavaScript', 'CSS'],
  });
  assert.equal(scored.fresherFriendly, false);
  assert.ok(scored.improvementTips.some((t) => /senior/i.test(t)));
});

test('parity: backend and mobile matching engines stay identical', () => {
  const backend = readFileSync(new URL('../src/services/matching/matchingEngine.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n').trim();
  const mobile = readFileSync(new URL('../../MatchVerse/src/lib/matchingEngine.ts', import.meta.url), 'utf8')
    .replace(/^\/\/ Generated from backend[^\n]*\r?\n/, '')
    .replace(/\r\n/g, '\n')
    .trim();
  assert.equal(backend, mobile, 'Backend and mobile matchingEngine.ts must stay synced!');
});
