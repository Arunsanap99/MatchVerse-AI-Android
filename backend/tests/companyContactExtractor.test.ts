import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../src/services/allotemetech/companyContactExtractor.js';

test('extractRecruitmentEmails allows hiring emails and rejects support/billing/aggregator emails', () => {
  const html = `
    <p>Customer support: support@acme.com | Billing: billing@acme.com | General: info@acme.com</p>
    <p>To apply, email careers@acme.com or talent@acme.com</p>
    <p>Also avoid careers@linkedin.com and logo@2x.png</p>
  `;
  const emails = extractRecruitmentEmails(html, 'acme.com');
  assert.deepEqual(emails, ['careers@acme.com', 'talent@acme.com']);
  assert.deepEqual(extractRecruitmentEmails('Send resume to rahul@acme.com for interview'), ['rahul@acme.com']);
  assert.deepEqual(extractRecruitmentEmails('Contact support@acme.com for customer support'), []);
});

test('extractRecruitmentPhones extracts only HR/recruitment-context numbers', () => {
  const html = `
    <p>Customer support: <a href="tel:+18005551234">+1-800-555-1234</a></p>
    <p>HR Recruitment Desk: <a href="tel:+919876543210">+91 98765 43210</a></p>
  `;
  assert.deepEqual(extractRecruitmentPhones(html), ['+919876543210']);
});

test('resolveApplicationChannel enforces exact 5-tier priority hierarchy', () => {
  assert.deepEqual(
    resolveApplicationChannel({
      officialOrAtsUrl: 'https://jobs.lever.co/acme/12345/apply',
      linkedinJobUrl: 'https://www.linkedin.com/jobs/view/4123456789',
      recruitmentEmail: 'careers@acme.com',
      recruitmentPhone: '+919876543210',
    }),
    { channel: 'official_apply', label: 'Apply Now', url: 'https://jobs.lever.co/acme/12345/apply', shouldPublish: true },
  );

  assert.deepEqual(
    resolveApplicationChannel({
      officialOrAtsUrl: 'https://himalayas.app/companies/acme/jobs/dev',
      linkedinJobUrl: 'https://www.linkedin.com/jobs/view/4123456789',
      recruitmentEmail: 'careers@acme.com',
    }),
    { channel: 'linkedin_job', label: 'Apply Now', url: 'https://www.linkedin.com/jobs/view/4123456789', shouldPublish: true },
  );

  assert.deepEqual(
    resolveApplicationChannel({ recruitmentEmail: 'careers@acme.com', recruitmentPhone: '+919876543210' }),
    { channel: 'email_apply', label: 'Email Apply', url: 'mailto:careers@acme.com', shouldPublish: true },
  );

  assert.deepEqual(
    resolveApplicationChannel({ recruitmentEmail: 'support@acme.com', recruitmentPhone: '+919876543210' }),
    { channel: 'contact_hr', label: 'Contact HR', url: 'tel:+919876543210', shouldPublish: true },
  );

  assert.deepEqual(resolveApplicationChannel({ officialOrAtsUrl: 'https://hiredoor.in/jobs/fake' }), {
    channel: 'draft_retry',
    label: 'Unavailable',
    url: null,
    shouldPublish: false,
  });
});

test('application channels reject aggregator contacts and unsafe mailto inputs', () => {
  assert.equal(resolveApplicationChannel({ recruitmentEmail: 'careers@hiredoor.in' }).shouldPublish, false);
  assert.equal(resolveApplicationChannel({ recruitmentEmail: 'jobs%0a@acme.com' }).shouldPublish, false);
  assert.equal(resolveApplicationChannel({ recruitmentPhone: '++919876543210' }).shouldPublish, false);
});
