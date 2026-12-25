import { it } from 'node:test';
import assert from 'node:assert/strict';
import { eligible, scoreJobMatch } from '../src/services/matching/matchingEngine.js';
import { eligible as mobileEligible } from '../../MatchVerse/src/lib/matchingEngine';
for (const check of [eligible, mobileEligible]) {
  it('excludes managers, senior roles, unmet experience and mandatory degrees', () => {
    for (const title of [
      'Senior Engineer',
      'Engineering Manager',
      'Sr. Data Scientist',
      'Principal Engineer',
      'Tech Lead',
    ])
      assert.equal(check(0, false, true, '', title), false);
    assert.equal(check(0, false, false, 'Minimum 3 years of experience', 'Developer'), false);
    assert.equal(check(1, false, false, '2-4 years of relevant experience', 'Developer'), false);
    assert.equal(check(0, false, false, '', 'Engineer', [], 2), false);
    assert.equal(check(0, false, false, 'A bachelor degree is required.', 'Developer'), false);
    assert.equal(check(0, false, false, 'A bachelor degree is required.', 'Developer', ['B.Tech']), true);
    assert.equal(check(0, false, false, 'Bachelor degree preferred.', 'Graduate Engineer'), true);
    assert.equal(check(2, true, false, '', 'Developer'), false);
  });
}
it('does not award missing skills or a generic discovery bonus', () => {
  const c = {
    skills: ['python'],
    preferredLocations: [],
    targetRoles: [],
    experienceYears: 0,
    remoteOnly: false,
  };
  const job = { id: '1', title: 'Intern', companyName: 'Fixture', remote: true, location: null, skills: [] };
  assert.ok(scoreJobMatch(c, job).score < 30);
  assert.ok(
    scoreJobMatch(c, { ...job, skills: ['python'] }).score >
      scoreJobMatch(c, { ...job, skills: ['java'] }).score,
  );
});
