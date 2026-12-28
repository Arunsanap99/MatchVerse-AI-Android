import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractChildSitemaps,
  extractJobUrlsFromSitemapXml,
  extractRobotsSitemaps,
  matchVacancyUrlByTitle,
} from '../src/services/ingestion/sitemapAndCrawlDiscovery.js';

test('extractJobUrlsFromSitemapXml keeps employer job URLs and drops unrelated/aggregator links', () => {
  const xml = `
    <urlset>
      <url><loc>https://acme.com/about</loc></url>
      <url><loc>https://acme.com/careers/software-engineer-intern</loc></url>
      <url><loc>https://careers.acme.com/jobs/backend-engineer-bengaluru</loc></url>
      <url><loc>https://devsunite.com/jobs/acme-swe</loc></url>
    </urlset>
  `;
  const urls = extractJobUrlsFromSitemapXml(xml, 'acme.com');
  assert.deepEqual(urls, [
    'https://acme.com/careers/software-engineer-intern',
    'https://careers.acme.com/jobs/backend-engineer-bengaluru',
  ]);
});

test('matchVacancyUrlByTitle matches exact job slug and rejects unrelated pages or generic career roots', () => {
  const m = matchVacancyUrlByTitle('Software Engineer Intern', [
    'https://acme.com/careers/',
    'https://acme.com/careers/marketing-lead',
    'https://acme.com/careers/software-engineer-intern',
  ]);
  assert.ok(m);
  assert.equal(m.url, 'https://acme.com/careers/software-engineer-intern');

  const li = matchVacancyUrlByTitle('Data Analyst', ['https://www.linkedin.com/jobs/view/3987654321']);
  assert.ok(li);
  assert.equal(li.url, 'https://www.linkedin.com/jobs/view/3987654321');
});

test('extractChildSitemaps and extractRobotsSitemaps discover nested job sitemaps safely', () => {
  const indexXml = `
    <sitemapindex>
      <sitemap><loc>https://acme.com/blog-sitemap.xml</loc></sitemap>
      <sitemap><loc>https://acme.com/careers-sitemap.xml</loc></sitemap>
      <sitemap><loc>https://careers.acme.com/jobs/sitemap.xml</loc></sitemap>
      <sitemap><loc>https://evil.example/jobs/sitemap.xml</loc></sitemap>
    </sitemapindex>
  `;
  assert.deepEqual(extractChildSitemaps(indexXml, 'acme.com'), [
    'https://acme.com/careers-sitemap.xml',
    'https://careers.acme.com/jobs/sitemap.xml',
  ]);

  const robots = `
    User-agent: *
    Allow: /
    Sitemap: https://acme.com/sitemap_index.xml
    Sitemap: https://evil.example/sitemap.xml
  `;
  assert.deepEqual(extractRobotsSitemaps(robots, 'acme.com'), ['https://acme.com/sitemap_index.xml']);
});
