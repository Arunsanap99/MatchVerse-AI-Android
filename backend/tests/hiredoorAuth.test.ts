import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkHireDoorAuthorization,
  parseHireDoorCard,
  runHireDoorAuthorizedSync,
} from '../src/services/ingestion/hiredoorDiscovery.js';

test('HireDoor authorization gate blocks when written permission is missing even if credentials exist', async () => {
  const prev = { ...process.env };
  try {
    process.env.HIREDOOR_EMAIL = 'test@example.com';
    process.env.HIREDOOR_PASSWORD = 'secret';
    delete process.env.HIREDOOR_WRITTEN_PERMISSION_VERIFIED;
    delete process.env.HIREDOOR_ALLOWED_SCOPE;

    const status = checkHireDoorAuthorization();
    assert.equal(status.authorized, false);
    assert.equal(status.hasCredentials, true);
    assert.ok(status.missingRequirements.includes('HIREDOOR_WRITTEN_PERMISSION_VERIFIED=true'));
    assert.ok(status.missingRequirements.includes('HIREDOOR_ALLOWED_SCOPE'));

    const res = await runHireDoorAuthorizedSync({ category: 'Tech', mode: 'incremental' });
    assert.equal(res.authorized, false);
    assert.equal(res.blocked, true);
    assert.equal(res.discovered, 0);
  } finally {
    process.env = prev;
  }
});

test('HireDoor authorization gate rejects expired permission date', () => {
  const prev = { ...process.env };
  try {
    process.env.HIREDOOR_WRITTEN_PERMISSION_VERIFIED = 'true';
    process.env.HIREDOOR_ALLOWED_SCOPE = 'public_jobs';
    process.env.HIREDOOR_EMAIL = 'test@example.com';
    process.env.HIREDOOR_PASSWORD = 'secret';
    process.env.HIREDOOR_PERMISSION_EXPIRES_AT = '2020-01-01T00:00:00Z';

    const status = checkHireDoorAuthorization();
    assert.equal(status.authorized, false);
    assert.ok(status.missingRequirements.some((m) => m.startsWith('HIREDOOR_PERMISSION_EXPIRES_AT')));
  } finally {
    process.env = prev;
  }
});

test('parseHireDoorCard extracts normalized metadata and skips auth noise', () => {
  const parsed = parseHireDoorCard({
    href: '/jobs/zscaler-intern-12345678',
    lines: ['Z', 'Zscaler', '2 days ago', 'Software Engineer Intern'],
    salaryText: '6 LPA',
    location: 'Bengaluru, India',
    batch: '2026',
    skills: ['TypeScript', 'Node.js'],
  });
  assert.ok(parsed);
  assert.equal(parsed.companyName, 'Zscaler');
  assert.equal(parsed.title, 'Software Engineer Intern');
  assert.equal(parsed.experienceLevel, 'internship');
  assert.equal(parsed.salaryText, '6 LPA');
  assert.equal(parsed.eligibleBatch, '2026');
  assert.deepEqual(parsed.skills, ['TypeScript', 'Node.js']);

  const loginNoise = parseHireDoorCard({
    href: '/jobs/login-prompt',
    lines: ['HireDoor', 'Sign in to view jobs'],
  });
  assert.equal(loginNoise, null);
});
