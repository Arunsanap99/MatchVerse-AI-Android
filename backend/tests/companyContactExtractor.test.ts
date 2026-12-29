import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../src/services/jobDiscovery/companyContactExtractor.js';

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

test('extractRecruitmentPhones and extractRecruitmentEmails reject real-world URL slugs, req IDs, accommodations, EEO, and ATS support', () => {
  // DevsUnite URL slug dec2026-026327 must never parse as tel:2026026327
  assert.deepEqual(
    extractRecruitmentPhones('## How to apply Sign in on the job page to apply: https://devsunite.com/jobs/merit-match-python-developer-intern-india-dec2026-026327'),
    [],
  );
  // Arbeitnow / MongoDB Req ID must never parse as a phone
  assert.deepEqual(
    extractRecruitmentPhones('<p>Inform your recruiter.</p><p><em>Req ID: 4273611222</em></p>'),
    [],
  );
  // Job code prefixed with letter (e.g. A70096121865) must never parse as a phone
  assert.deepEqual(
    extractRecruitmentPhones('Sobre a Vaga Código da vaga: A70096121865 Hiring ASAP'),
    [],
  );
  // Himalayas disability/accommodation hotlines
  assert.deepEqual(
    extractRecruitmentPhones('If you require an accommodation, please contact Guidehouse Recruiting at 1-571-633-1711.'),
    [],
  );
  assert.deepEqual(
    extractRecruitmentPhones('Equal Pay and Opportunities Act, please inform us immediately. You can contact us at 833-271-4269 to report the issue.'),
    [],
  );
  // Jobicy / WWR accommodation, benefits, and application-assistance emails
  assert.deepEqual(
    extractRecruitmentEmails('Reasonable accommodations during the application process should contact accommodations@hioscar.com.'),
    [],
  );
  assert.deepEqual(
    extractRecruitmentEmails('To request an accommodation to complete the application form, contact benefits@axiomlaw.com.'),
    [],
  );
  assert.deepEqual(
    extractRecruitmentEmails('Requests for persons with disabilities throughout recruitment can be directed to recruitment@alimentiv.com.'),
    [],
  );
  assert.deepEqual(
    extractRecruitmentEmails('If you need assistance completing our online job application, email application-assistance@redhat.com.'),
    [],
  );
  assert.deepEqual(
    extractRecruitmentEmails('Stay vigilant against scams; if you have any questions please contact jobs@customer.io.'),
    [],
  );
  assert.deepEqual(
    extractRecruitmentEmails("A member of Talent 'talent@salsify.com' will be reaching out about next steps."),
    [],
  );
  // Real recruiter contacts still pass
  assert.deepEqual(
    extractRecruitmentPhones('Ihr Ansprechpartner Herr Marcus Widmann | Tel.: +49 89 890648118'),
    ['+4989890648118'],
  );
  assert.deepEqual(
    extractRecruitmentEmails('Resume to: taxstaffing@gmail.com'),
    ['taxstaffing@gmail.com'],
  );
});
