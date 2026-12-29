import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyCategory,
  decodeHtmlEntities,
  extractLocationTokens,
  filterByExperience,
  filterByLocation,
  findMatchingAtsApplyLink,
  normalizeCompanyKey,
  normalizeJobType,
  normalizeWorkMode,
  parseJobDescription,
  stripHtml,
  toHyphenSlug,
  tokenizeTitle,
} from '../src/services/jobDiscovery/atsMatcher.js';
import {
  decodeSerializedJsonString,
  extractDirectApplyLinkFromHtml,
  isValidCompanyLogo,
} from '../src/services/jobDiscovery/directApplyExtractor.js';
import { cleanCompanyName, extractDomain } from '../src/services/jobDiscovery/logoFinder.js';

test('AlloteMeTech parity: decodeHtmlEntities, stripHtml, parseJobDescription', () => {
  assert.equal(decodeHtmlEntities('&amp;lt;b&amp;gt;Hi&#39;s&amp;lt;/b&amp;gt;'), "<b>Hi's</b>");
  assert.equal(stripHtml('<p>Hello <b>World</b></p><ul><li>Item 1</li></ul>'), 'Hello World ● Item 1');

  const parsed = parseJobDescription(
    `<p>Build scalable APIs.</p>
     <h3>Key Responsibilities</h3>
     <ul><li>Design REST API services in Node.js</li></ul>
     <h3>Requirements</h3>
     <ul><li>Strong TypeScript and PostgreSQL skills</li></ul>`,
    'Backend Engineer',
  );
  assert.ok(parsed.description.includes('Build scalable APIs.'));
  assert.deepEqual(parsed.responsibilities, ['Design REST API services in Node.js']);
  assert.deepEqual(parsed.requirements, ['Strong TypeScript and PostgreSQL skills']);
  assert.ok(parsed.tags.includes('TypeScript'));
  assert.ok(parsed.tags.includes('Node.js'));
  assert.ok(parsed.tags.includes('PostgreSQL'));
});

test('AlloteMeTech parity: category, experience, location, jobType, workMode', () => {
  assert.equal(classifyCategory('Software Engineer', 'Engineering', ''), 'Tech');
  assert.equal(classifyCategory('Accountant', 'Finance', ''), 'Non-Tech');
  assert.equal(normalizeJobType('Summer Internship'), 'Internship');
  assert.equal(normalizeWorkMode('Hybrid - Pune'), 'Hybrid');

  assert.equal(filterByExperience('Software Engineer Intern', 'No prior experience', 'fresher_intern'), true);
  assert.equal(filterByExperience('Senior Software Engineer', '5+ years experience', 'fresher_intern'), false);
  assert.equal(filterByExperience('Senior Staff Engineer', '5+ years', '3_plus'), true);

  assert.equal(filterByLocation('Bangalore, India', 'On-site', 'india'), true);
  assert.equal(filterByLocation('San Francisco, CA', 'On-site', 'us'), true);
  assert.equal(filterByLocation('Berlin, Germany', 'On-site', 'india'), false);
  assert.equal(filterByLocation('Remote', 'Remote', 'india', '', true), true);
});

test('AlloteMeTech parity: company slug normalization, title tokenization, location synonyms', () => {
  assert.equal(normalizeCompanyKey('Acme Technologies Pvt. Ltd.'), 'acme');
  assert.equal(toHyphenSlug('Stripe & Co'), 'stripe-co');
  assert.deepEqual(tokenizeTitle('Senior Software Engineer (Remote) [US]'), ['senior', 'software', 'engineer']);
  const locTokens = extractLocationTokens('Bangalore');
  assert.ok(locTokens.includes('bengaluru') && locTokens.includes('bangalore'));
});

test('AlloteMeTech parity: findMatchingAtsApplyLink scoring thresholds and caching', async () => {
  let lookupCalls = 0;
  let scrapeCalls = 0;
  const cache = new Map<string, unknown>();

  const findCos = async () => {
    lookupCalls++;
    return [{ _id: '1', name: 'Acme', slug: 'acme', platform: 'greenhouse', token: 'acme' }];
  };
  const scrape = async () => {
    scrapeCalls++;
    return [
      {
        externalId: '101',
        title: 'Backend Software Engineer',
        postedAt: new Date(),
        applyLink: 'https://job-boards.greenhouse.io/acme/jobs/101',
        location: 'Bengaluru, India',
        workMode: 'On-site',
        jobType: 'Full-time',
        department: 'Engineering',
        description: '',
      },
      {
        externalId: '102',
        title: 'Intern',
        postedAt: new Date(),
        applyLink: 'https://job-boards.greenhouse.io/acme/jobs/102',
        location: 'New York, NY',
        workMode: 'On-site',
        jobType: 'Internship',
        department: 'Ops',
        description: '',
      },
    ];
  };

  // Exact match
  const m1 = await findMatchingAtsApplyLink('Acme Pvt. Ltd.', 'Backend Software Engineer', 'Bangalore', cache, findCos, scrape);
  assert.equal(m1?.applyLink, 'https://job-boards.greenhouse.io/acme/jobs/101');
  assert.equal(m1?.platform, 'greenhouse');

  // Second query reuses both company and jobs caches
  const m2 = await findMatchingAtsApplyLink('Acme Pvt. Ltd.', 'Intern', 'Mumbai', cache, findCos, scrape);
  assert.equal(m2, null); // generic single-word "intern" without location match rejected
  assert.equal(lookupCalls, 1);
  assert.equal(scrapeCalls, 1);
});

test('AlloteMeTech parity: extractDirectApplyLinkFromHtml priority & logoFinder helpers', () => {
  assert.equal(decodeSerializedJsonString(String.raw`https:\/\/example.com\/apply\u003Fid=1`), 'https://example.com/apply?id=1');
  assert.equal(
    extractDirectApplyLinkFromHtml(String.raw`{\"applicationLink\":\"https:\/\/jobs.lever.co\/acme\/1234\"}`),
    'https://jobs.lever.co/acme/1234',
  );
  // Exact original AlloteMeTech behavior: html.match() checks only the FIRST matching alt field,
  // so a hiredoor.in applyUrl before externalUrl returns null (falls through to Google Forms).
  assert.equal(
    extractDirectApplyLinkFromHtml('{"applyUrl":"https://hiredoor.in/jobs/abc","externalUrl":"https://careers.acme.com/role/9"}'),
    null,
  );
  assert.equal(
    extractDirectApplyLinkFromHtml('{"externalUrl":"https://careers.acme.com/role/9"}'),
    'https://careers.acme.com/role/9',
  );
  // Template Google Form ID excluded
  assert.equal(
    extractDirectApplyLinkFromHtml('https://docs.google.com/forms/d/1FAIpQLSfQWc_lv_mvwR3mbksJyjCTUjiOgEFjty8N36em97v2diOP_w/viewform'),
    null,
  );
  assert.equal(extractDirectApplyLinkFromHtml('https://forms.gle/validForm123'), 'https://forms.gle/validForm123');

  assert.equal(extractDomain('https://www.airbnb.com/careers', 'airbnb'), 'airbnb.com');
  assert.equal(extractDomain('https://boards.greenhouse.io/stripe', 'stripe'), 'stripe.com');
  assert.equal(cleanCompanyName('Stripe Technologies Inc.'), 'Stripe');
  assert.equal(isValidCompanyLogo('https://www.google.com/s2/favicons?sz=16&domain=stripe.com'), false);
  assert.equal(isValidCompanyLogo('https://cdn.example.com/logo.png'), true);
});
