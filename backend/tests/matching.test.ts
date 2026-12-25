import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  matchesTerms,
  extractResumeProfileFromText,
  scoreJobMatch,
} from '../src/services/matching/matchingEngine.js';

describe('Resume Parser & Explainable Matching Engine', () => {
  it('extracts skills, experience years, education, and projects', () => {
    const sample = [
      'B.Tech Computer Science, Example University',
      'Built a React Native and TypeScript job portal project using Supabase and Node.js',
      '2 years of experience in full-stack development with PostgreSQL and Docker.',
    ].join('\n');

    const extracted = extractResumeProfileFromText(sample);
    assert.ok(extracted.skills.includes('react native'));
    assert.ok(extracted.skills.includes('typescript'));
    assert.ok(extracted.skills.includes('supabase'));
    assert.equal(extracted.experienceYears, 2);
    assert.equal(extracted.education.length, 1);
    assert.equal(extracted.projects.length, 1);
  });

  it('produces explainable high & low match scores with improvement tips', () => {
    const candidate = {
      skills: ['typescript', 'react', 'node.js'],
      experienceYears: 0,
      targetRoles: ['frontend engineer'],
      preferredLocations: ['remote'],
      remoteOnly: true,
    };

    const strong = scoreJobMatch(candidate, {
      id: 'j1',
      title: 'Junior Frontend Engineer',
      companyName: 'Acme',
      location: 'Remote',
      remote: true,
      skills: ['typescript', 'react'],
    });
    assert.ok(strong.score >= 80);
    assert.equal(strong.fresherFriendly, true);
    assert.equal(strong.missingSkills.length, 0);

    const low = scoreJobMatch(candidate, {
      id: 'j2',
      title: 'Staff Kubernetes Security Engineer',
      companyName: 'BigCo',
      location: 'Berlin',
      remote: false,
      skills: ['kubernetes', 'rust', 'go', 'terraform'],
    });
    assert.ok(low.score < 45);
    assert.ok(low.missingSkills.length >= 3);
    assert.ok(low.improvementTips.length >= 1);
  });
});

it('does not count ages or study duration as work experience', () => {
  assert.equal(
    extractResumeProfileFromText(
      '23 years old. Degree duration 4 years. 2.5 years of professional experience',
    ).experienceYears,
    2.5,
  );
});
it('matches short skills on token boundaries', () => {
  const job = { title: 'Retail Analyst', skills: [], location: null, companyName: 'Example', remote: true };
  assert.equal(matchesTerms(['ai'], job), false);
  assert.equal(matchesTerms(['ai'], { ...job, title: 'AI Analyst' }), true);
});
