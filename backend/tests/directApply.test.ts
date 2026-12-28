import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyJobUrl,
  deriveCompanyCareersUrl,
  deriveCompanyWebsiteUrl,
  extractDirectApplyUrlFromHtml,
  isExactCanonicalLinkedInJobUrl,
  normalizeJobApplicationUrls,
  upgradeToDirectApplyEndpoint,
} from '../src/services/ingestion/directApply.js';

test('upgradeToDirectApplyEndpoint upgrades Lever, Ashby, and Rippling cleanly', () => {
  const lever = upgradeToDirectApplyEndpoint('https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234');
  assert.equal(lever.jobDetailsUrl, 'https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234');
  assert.equal(lever.applyUrl, 'https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234/apply');

  const ashby = upgradeToDirectApplyEndpoint('https://jobs.ashbyhq.com/openai/4ef5bf23-cf0e-4b97-a639-11f963c91234');
  assert.equal(ashby.applyUrl, 'https://jobs.ashbyhq.com/openai/4ef5bf23-cf0e-4b97-a639-11f963c91234/application');

  const rippling = upgradeToDirectApplyEndpoint('https://ats.rippling.com/rippling/jobs/cbb5e085-fd2c-4367-a237-b12345678901');
  assert.equal(rippling.applyUrl, 'https://ats.rippling.com/rippling/jobs/cbb5e085-fd2c-4367-a237-b12345678901/apply');
});

test('classifyJobUrl distinguishes direct, listing, homepage, aggregator, and invalid', () => {
  assert.equal(classifyJobUrl('https://job-boards.greenhouse.io/capco/jobs/8401483'), 'direct');
  assert.equal(classifyJobUrl('https://salesforce.wd12.myworkdayjobs.com/External_Career_Site/job/Bengaluru/Intern_JR123'), 'direct');
  assert.equal(classifyJobUrl('https://www.coinbase.com/careers/positions/8232211'), 'direct');
  assert.equal(classifyJobUrl('https://himalayas.app/companies/acme/jobs/dev'), 'listing');
  assert.equal(classifyJobUrl('https://www.arbeitnow.com/jobs/companies/emil/staff'), 'listing');
  assert.equal(classifyJobUrl('https://www.arbeitnow.nl/jobs/companies/example/role-1'), 'listing');
  assert.equal(classifyJobUrl('https://www.arbeitnow.fr/jobs/companies/example/role-2'), 'listing');
  assert.equal(classifyJobUrl('https://www.arbeitnow.ch/jobs/companies/example/role-3'), 'listing');
  assert.equal(classifyJobUrl('https://devsunite.com/jobs/spark-backend'), 'listing');
  assert.equal(classifyJobUrl('https://acme.com/careers'), 'homepage');
  assert.equal(classifyJobUrl('https://hiredoor.in/jobs/test-1234'), 'invalid');
  assert.equal(classifyJobUrl('http://localhost:3000/apply'), 'invalid');
});

test('deriveCompanyCareersUrl and deriveCompanyWebsiteUrl avoid aggregator domains', () => {
  assert.equal(
    deriveCompanyCareersUrl('https://job-boards.greenhouse.io/capco/jobs/8401483'),
    'https://job-boards.greenhouse.io/capco',
  );
  assert.equal(
    deriveCompanyCareersUrl('https://genpact.wd108.myworkdayjobs.com/External_Careers/job/Noida/Intern_JR1'),
    'https://genpact.wd108.myworkdayjobs.com/External_Careers',
  );
  assert.equal(
    deriveCompanyWebsiteUrl('https://genpact.wd108.myworkdayjobs.com/External_Careers/job/Noida/Intern_JR1'),
    null,
  );
  assert.equal(deriveCompanyCareersUrl('https://himalayas.app/companies/acme/jobs/dev'), null);
  assert.equal(deriveCompanyWebsiteUrl('https://himalayas.app/companies/acme/jobs/dev'), null);
});

test('normalizeJobApplicationUrls separates all four fields and labels fallback properly', () => {
  const direct = normalizeJobApplicationUrls({
    applyUrl: 'https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234?utm_source=test',
    sourceId: 'lever',
  });
  assert.equal(direct.applyUrlKind, 'direct');
  assert.equal(direct.applyLabel, 'Apply Now');
  assert.equal(direct.applyUrl, 'https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234/apply');
  assert.equal(direct.jobDetailsUrl, 'https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234');
  assert.equal(direct.companyCareersUrl, 'https://jobs.lever.co/fampay');

  const listing = normalizeJobApplicationUrls({
    applyUrl: 'https://himalayas.app/companies/acme/jobs/backend-dev',
    sourceId: 'himalayas',
  });
  assert.equal(listing.applyUrlKind, 'listing');
  assert.equal(listing.applyLabel, 'Unavailable');
  assert.equal(listing.jobDetailsUrl, 'https://himalayas.app/companies/acme/jobs/backend-dev');
  assert.equal(listing.companyCareersUrl, null);

  const devsunite = normalizeJobApplicationUrls({
    applyUrl: 'https://devsunite.com/jobs/spark-backend',
    sourceId: 'devsunite',
  });
  assert.equal(devsunite.applyUrlKind, 'listing');
  assert.equal(devsunite.applyLabel, 'Unavailable');
  assert.equal(devsunite.jobDetailsUrl, 'https://devsunite.com/jobs/spark-backend');
});

test('scraped employer homepage stays separate from the application link', () => {
  const applyUrl = 'https://jobs.lever.co/acme/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234';
  const normalize = (companyWebsiteUrl: string) => normalizeJobApplicationUrls({ applyUrl, companyWebsiteUrl });
  assert.equal(normalize('https://acme.se/about').companyWebsiteUrl, 'https://acme.se/about');
  assert.equal(normalize('https://acme.se/about').applyUrl, applyUrl + '/apply');
  assert.equal(normalize('https://www.linkedin.com/company/acme').companyWebsiteUrl, null);
  assert.equal(normalize('https://127.0.0.1').companyWebsiteUrl, null);
});

test('extractDirectApplyUrlFromHtml extracts employer/ATS links and blocks aggregators and policy paths', () => {
  const escapedNext = String.raw`{\"applicationLink\":\"https:\/\/jobs.lever.co\/fampay\/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234?utm_source=agg\"}`;
  assert.equal(
    extractDirectApplyUrlFromHtml(escapedNext),
    'https://jobs.lever.co/fampay/b11c81ce-fe5c-4eb6-a3e1-d268dd3a1234/apply',
  );

  const aggregatorOnly = '{"applyUrl":"https://hiredoor.in/jobs/fake-123","externalUrl":"https://www.linkedin.com/jobs/view/1234567890"}';
  assert.equal(extractDirectApplyUrlFromHtml(aggregatorOnly), null);

  const policyPath = '{"applyUrl":"https://acme.com/careers/applicant-privacy-notice"}';
  assert.equal(extractDirectApplyUrlFromHtml(policyPath), null);

  const validEmployer = '{"directApplyUrl":"https://www.coinbase.com/careers/positions/8232211"}';
  assert.equal(extractDirectApplyUrlFromHtml(validEmployer), 'https://www.coinbase.com/careers/positions/8232211');
});

test('isExactCanonicalLinkedInJobUrl allows only verified canonical LinkedIn vacancy URLs', () => {
  assert.equal(isExactCanonicalLinkedInJobUrl('https://www.linkedin.com/jobs/view/4123456789'), true);
  assert.equal(isExactCanonicalLinkedInJobUrl('https://linkedin.com/jobs/view/4123456789/'), true);
  assert.equal(isExactCanonicalLinkedInJobUrl('https://www.linkedin.com/jobs/search/?keywords=engineer'), false);
  assert.equal(isExactCanonicalLinkedInJobUrl('https://www.linkedin.com/jobs/view/software-engineer-4123456789'), false);
  assert.equal(isExactCanonicalLinkedInJobUrl('http://www.linkedin.com/jobs/view/4123456789'), false);
  assert.equal(isExactCanonicalLinkedInJobUrl('https://evil-linkedin.com/jobs/view/4123456789'), false);
});
