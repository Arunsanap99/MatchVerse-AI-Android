import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractLeadCity,
  isInternalOnlyApplyUrl,
  isLeadAggregatorUrl,
  parseIndependentLeadTitle,
} from '../src/services/ingestion/adapters/independentLeadSearch.js';

test('parseIndependentLeadTitle handles real Talentd, Freshershunt, FreshersVoice, and Weekday titles', () => {
  assert.deepEqual(
    parseIndependentLeadTitle('Qualcomm Hiring Interim Engineering Intern (Hyderabad) | Freshers | Talentd'),
    { companyName: 'Qualcomm', jobTitle: 'Interim Engineering Intern', location: 'Hyderabad, India', experienceLevel: 'intern' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Backend Engineer Intern at Juspay | Mumbai | Freshers | Talentd'),
    { companyName: 'Juspay', jobTitle: 'Backend Engineer Intern', location: 'Mumbai, India', experienceLevel: 'intern' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Siemens Noida Hiring Software Engineer Intern | Java, Vue.js | Talentd'),
    { companyName: 'Siemens', jobTitle: 'Software Engineer Intern', location: 'Noida, India', experienceLevel: 'intern' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Associate Software Engineer Intern Jobs at Vcheck - Apply Now | ₹3-3.5 LPA | Talentd'),
    { companyName: 'Vcheck', jobTitle: 'Associate Software Engineer Intern', location: null, experienceLevel: 'intern' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Infosys Off Campus Drive 2026 | Specialist Programmer & DSE Trainee | 2024–26 Batch — Apply Now'),
    { companyName: 'Infosys', jobTitle: 'Specialist Programmer & DSE Trainee', location: null },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('EY GDS Off Campus Drive 2026 | Associate Analyst, Testing BCM & WAM | India & Chennai — Apply Now - Freshershunt'),
    { companyName: 'EY GDS', jobTitle: 'Associate Analyst, Testing BCM & WAM', location: 'Chennai, India', experienceLevel: 'entry' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('CISCO Off Campus Drive 2026: Software Engineer'),
    { companyName: 'CISCO', jobTitle: 'Software Engineer', location: null },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Google hiring for Entry Level Software Engineer Graduate job at Google'),
    { companyName: 'Google', jobTitle: 'Entry Level Software Engineer Graduate', location: null, experienceLevel: 'entry' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Accenture in India hiring for Custom Software Engineer'),
    { companyName: 'Accenture', jobTitle: 'Custom Software Engineer', location: null },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('PhonePe hiring for Software Engineer(1-3yrs)'),
    { companyName: 'PhonePe', jobTitle: 'Software Engineer', location: null, minYears: 1, maxYears: 3 },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Pearson Internship 2026 | Associate Software Engineer Intern (Frontend) | Bangalore — Apply Now'),
    { companyName: 'Pearson', jobTitle: 'Associate Software Engineer Intern (Frontend)', location: 'Bangalore, India', experienceLevel: 'intern' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Jio Summer Internship 2026 | Summer Trainee | B.E/B.Tech | Mumbai — Apply Now'),
    { companyName: 'Jio', jobTitle: 'Summer Trainee', location: 'Mumbai, India', experienceLevel: 'intern' },
  );
  assert.deepEqual(
    parseIndependentLeadTitle('Intuit Internship 2027 | Software Engineering Intern | Bangalore — Apply Now - Freshershunt'),
    { companyName: 'Intuit', jobTitle: 'Software Engineering Intern', location: 'Bangalore, India', experienceLevel: 'intern' },
  );
});

test('parseIndependentLeadTitle rejects listicles, editorial pages, and aggregator companies', () => {
  assert.equal(
    parseIndependentLeadTitle('Companies Hiring Freshers in India (October 2026) | 15 Live Openings — Updated Weekly - Freshershunt'),
    null,
  );
  assert.equal(
    parseIndependentLeadTitle('How to Track Off Campus Drives Before They Close | 2026 Batch Checklist'),
    null,
  );
  assert.equal(
    parseIndependentLeadTitle('Latest Off Campus Drives 2026, Apply Online!'),
    null,
  );
  assert.equal(
    parseIndependentLeadTitle('Jobgether hiring for Software Engineer (Fullstack)'),
    null,
  );
  assert.equal(
    parseIndependentLeadTitle('Software Engineering Intern Jobs | Software Engineering Intern Career Opportunities | Talentd'),
    null,
  );
});

test('isInternalOnlyApplyUrl, isLeadAggregatorUrl, and extractLeadCity', () => {
  assert.equal(isInternalOnlyApplyUrl('https://acme.example.com/internal/job/12345'), true);
  assert.equal(isInternalOnlyApplyUrl('https://jobs.lever.co/acme/12345'), false);
  assert.equal(isLeadAggregatorUrl('https://www.talentd.in/jobs/abc'), true);
  assert.equal(isLeadAggregatorUrl('https://jobs.weekday.works/wkdy123'), true);
  assert.equal(isLeadAggregatorUrl('https://www.freshersvoice.com/cisco-off-campus-drive'), true);
  assert.equal(isLeadAggregatorUrl('https://freshershunt.in/infosys-off-campus-drive-2026/'), true);
  assert.equal(isLeadAggregatorUrl('https://www.linkedin.com/jobs/view/1234567890'), false);
  assert.equal(isLeadAggregatorUrl('https://jobs.ashbyhq.com/juspay/12345'), false);
  assert.equal(extractLeadCity('Hiring in Bengaluru and remote'), 'Bengaluru, India');
  assert.equal(extractLeadCity('Remote worldwide role'), null);
});
