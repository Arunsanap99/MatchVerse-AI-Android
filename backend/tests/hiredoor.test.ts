import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cleanApplyUrl,
  extractDirectApplyLinkFromHtml,
  extractHireDoorJobLinksFromHtml,
  isHireDoorRobotsAllowed,
  isValidHireDoorJobUrl,
  mapHireDoorDetailToCandidate,
  maskEmail,
  normalizeHireDoorJobUrl,
  parseRelativePostedAt,
  sanitizeHireDoorText,
} from '../src/services/ingestion/adapters/hiredoor.js';
import { isValidCompanyLogoUrl, validateAndNormalizeJobWithReason } from '../src/services/ingestion/validator.js';

test('maskEmail redacts local part safely', () => {
  assert.equal(maskEmail('alice.example@gmail.com'), 'al*****@gmail.com');
  assert.equal(maskEmail('a@b.co'), 'a**@b.co');
  assert.equal(maskEmail(''), null);
});

test('isValidHireDoorJobUrl accepts only hashed job detail slugs', () => {
  assert.equal(isValidHireDoorJobUrl('https://hiredoor.in/jobs/software-engineer-45ea59'), true);
  assert.equal(isValidHireDoorJobUrl('https://hiredoor.in/jobs/data-analyst-ab12cd34'), true);
  assert.equal(isValidHireDoorJobUrl('https://hiredoor.in/jobs/internships'), false);
  assert.equal(isValidHireDoorJobUrl('https://hiredoor.in/jobs/jobs-in-bangalore'), false);
  assert.equal(isValidHireDoorJobUrl('https://hiredoor.in/jobs/'), false);
  assert.equal(isValidHireDoorJobUrl('https://example.com/jobs/software-engineer-45ea59'), false);
  assert.equal(
    normalizeHireDoorJobUrl('https://hiredoor.in/jobs/Software-Engineer-45EA59/?ref=home#top'),
    'https://hiredoor.in/jobs/software-engineer-45ea59',
  );
});

test('extractHireDoorJobLinksFromHtml deduplicates and filters invalid slugs', () => {
  const html = `
    <a href="/jobs/internships">Internships</a>
    <a href="/jobs/backend-dev-12ab34">Job 1</a>
    <a href="https://hiredoor.in/jobs/backend-dev-12ab34?utm=1">Job 1 dup</a>
    <a href="https://hiredoor.in/jobs/product-manager-98fe76/">Job 2</a>
    <a href="/jobs/jobs-in-pune">Pune</a>
  `;
  assert.deepEqual(extractHireDoorJobLinksFromHtml(html), [
    'https://hiredoor.in/jobs/backend-dev-12ab34',
    'https://hiredoor.in/jobs/product-manager-98fe76',
  ]);
});

test('cleanApplyUrl and extractDirectApplyLinkFromHtml enforce official external URLs', () => {
  assert.equal(cleanApplyUrl('https://hiredoor.in/jobs/test-1234'), null);
  assert.equal(cleanApplyUrl('http://localhost:3000/apply'), null);
  assert.equal(cleanApplyUrl('mailto:hr@company.com'), null);
  assert.equal(cleanApplyUrl('https://boards.greenhouse.io/acme/jobs/12345'), 'https://boards.greenhouse.io/acme/jobs/12345');
  assert.equal(
    cleanApplyUrl('https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fdocs.google.com%2Fforms%2Fd%2Fabc123'),
    'https://docs.google.com/forms/d/abc123',
  );

  const nextPayload = `self.__next_f.push([1,"{\\"applicationLink\\":\\"https:\\/\\/jobs.lever.co\\/acme\\/role-1\\"}"])`;
  assert.equal(extractDirectApplyLinkFromHtml(nextPayload), 'https://jobs.lever.co/acme/role-1');

  const gformHtml = `<p>Apply via https://docs.google.com/forms/d/e/1FAIpQLScValidFormId123/viewform</p>`;
  assert.equal(
    extractDirectApplyLinkFromHtml(gformHtml),
    'https://docs.google.com/forms/d/e/1FAIpQLScValidFormId123/viewform',
  );
});

test('isHireDoorRobotsAllowed matches hiredoor.in robots policy', () => {
  const robots = `
User-Agent: *
Allow: /
Disallow: /admin
Disallow: /admin/
Disallow: /api/
`;
  assert.equal(isHireDoorRobotsAllowed(robots, '/'), true);
  assert.equal(isHireDoorRobotsAllowed(robots, '/jobs'), true);
  assert.equal(isHireDoorRobotsAllowed(robots, '/non-tech'), true);
  assert.equal(isHireDoorRobotsAllowed(robots, '/admin'), false);
  assert.equal(isHireDoorRobotsAllowed(robots, '/api/apply/123'), false);
});

test('sanitizeHireDoorText and parseRelativePostedAt normalize output', () => {
  assert.equal(sanitizeHireDoorText('Apply on https://hiredoor.in/jobs/foo via HireDoor'), 'Apply on via');
  const now = new Date('2026-12-28T10:00:00.000Z');
  assert.equal(parseRelativePostedAt('5h ago', now), '2026-12-28T05:00:00.000Z');
  assert.equal(parseRelativePostedAt('2d ago', now), '2026-12-26T10:00:00.000Z');
});

test('mapHireDoorDetailToCandidate integrates cleanly with validator', () => {
  const candidate = mapHireDoorDetailToCandidate(
    {
      title: 'Software Engineer Intern',
      companyName: 'Acme Labs',
      location: 'Bengaluru, India',
      workMode: 'Remote',
      jobType: 'Internship',
      salary: '₹25,000/month',
      eligibleBatch: '2026',
      experience: '0-1 years',
      description: 'Build TypeScript APIs and React UI.',
      responsibilities: ['Ship features', 'Write tests'],
      requirements: ['TypeScript', 'SQL'],
      tags: ['TypeScript', 'Node.js', 'React'],
      postedTime: '3h ago',
    },
    'https://hiredoor.in/jobs/software-engineer-intern-abc123',
    'Tech',
    'https://boards.greenhouse.io/acmelabs/jobs/99999',
    new Date('2026-12-28T10:00:00.000Z'),
  );
  const validated = validateAndNormalizeJobWithReason(candidate);
  assert.ok(validated.job);
  assert.equal(validated.job.sourceId, 'hiredoor');
  assert.equal(validated.job.remote, true);
  assert.equal(validated.job.applyUrl, 'https://boards.greenhouse.io/acmelabs/jobs/99999');
  assert.ok(validated.job.skills.includes('Tech'));
  assert.ok(validated.job.skills.includes('TypeScript'));

  assert.equal(isValidCompanyLogoUrl('https://cdn.example.com/companies/acme-logo.png'), true);
  assert.equal(isValidCompanyLogoUrl('https://hiredoor.in/images/logos/hiredoor-logo.png'), false);
  assert.equal(isValidCompanyLogoUrl('https://www.google.com/s2/favicons?sz=16&domain=acme.com'), false);
  assert.equal(isValidCompanyLogoUrl('data:image/png;base64,abc'), false);
  assert.equal(isValidCompanyLogoUrl('http://insecure.example.com/logo.png'), false);
});
