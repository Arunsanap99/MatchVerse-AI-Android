import assert from 'node:assert/strict';
import test from 'node:test';

import { extractEmployerDomainFromUrl } from '../src/services/ingestion/companyLogos.js';
import {
  extractVerifiedDomain,
  isRasterLogoUrl,
  isSharedNonEmployerHost,
  normalizeEmployerDomain,
  parseCompanyHtmlMetadata,
} from '../src/services/companyBrand.js';
import { convertToInr, loadFxRates } from '../src/services/fxRates.js';

test('FX rates merges Frankfurter ECB and ExchangeRate-API and converts accurately to INR', async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('open.er-api.com')) {
      return new Response(
        JSON.stringify({
          result: 'success',
          time_last_update_utc: 'Mon, 28 Dec 2026 00:02:31 +0000',
          rates: { USD: 0.011, PEN: 0.038, PHP: 0.62, CAD: 0.015 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        base: 'INR',
        date: '2026-12-28',
        rates: { USD: 0.0108, EUR: 0.01, GBP: 0.0085 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  const snap = await loadFxRates({ fetchFn: mockFetch, nowMs: Date.parse('2026-12-28T12:00:00Z') });
  assert.equal(snap.base, 'INR');
  assert.equal(snap.date, '2026-12-28');
  assert.equal(snap.stale, false);
  // ECB overrides USD, ER-API supplies PEN/PHP
  assert.equal(snap.rates.USD, 0.0108);
  assert.equal(snap.rates.PEN, 0.038);
  assert.equal(snap.rates.PHP, 0.62);
  assert.equal(snap.rates.INR, 1);

  assert.equal(convertToInr(100000, 'INR', snap.rates), 100000);
  const usdToInr = convertToInr(1080, 'USD', snap.rates);
  assert.ok(usdToInr !== null && Math.abs(usdToInr - 100000) < 0.01);
  assert.equal(convertToInr(100, 'ZZZ', snap.rates), null);
});

test('never treats shared ATS hosts or aggregators as official employer domains', () => {
  for (const url of [
    'https://boards.greenhouse.io/stripe/jobs/12345',
    'https://jobs.lever.co/cred/11111111-1111-1111-1111-111111111111',
    'https://jobs.ashbyhq.com/notion/abcdef',
    'https://apply.workable.com/j/098ED84D17',
    'https://jobs.smartrecruiters.com/Freshworks/744000168700409',
    'https://company.wd5.myworkdayjobs.com/en-US/careers',
    'https://www.linkedin.com/jobs/view/123',
    'https://devsunite.com/jobs/bildx-ai-full-stack-ai-developer-intern-india-dec2026-4b05dd',
    'https://www.arbeitnow.nl/jobs/companies/example/role-123',
    'https://www.arbeitnow.co.uk/jobs/companies/openai/software-engineer-guardian-london-453619',
    'https://himalayas.app/companies/acme/jobs/engineer',
    'https://hiredoor.in/jobs/123',
    'http://stripe.com/jobs/search?gh_jid=1',
    'https://127.0.0.1/careers',
  ]) {
    assert.equal(extractVerifiedDomain(url), null, `Expected null domain for ${url}`);
  }
  assert.equal(isSharedNonEmployerHost('jobs.lever.co'), true);
  assert.equal(isSharedNonEmployerHost('devsunite.com'), true);
  assert.equal(isSharedNonEmployerHost('arbeitnow.fr'), true);
  assert.equal(extractEmployerDomainFromUrl('https://www.arbeitnow.nl/jobs/companies/example/role-123'), null);
  assert.equal(extractEmployerDomainFromUrl('https://www.arbeitnow.ch/jobs/companies/example/role-456'), null);
  assert.equal(extractEmployerDomainFromUrl('https://www.arbeitnow.fr/jobs/companies/example/role-789'), null);
  assert.equal(extractEmployerDomainFromUrl('https://salesforce.wd12.myworkdayjobs.com/External/job/Bengaluru/SWE'), null);
  assert.equal(extractEmployerDomainFromUrl('https://ultraviolette.zohorecruit.in/jobs/Careers/12345'), null);
  assert.equal(extractEmployerDomainFromUrl('https://careers.coinbase.com/positions/8232211'), 'coinbase.com');
  assert.equal(isRasterLogoUrl('https://devsunite.com/devsunite-logo-icon-dark-theme.png'), false);
  assert.equal(isRasterLogoUrl('https://www.google.com/s2/favicons?sz=128&domain=arbeitnow.nl'), false);
  assert.equal(isRasterLogoUrl('https://www.google.com/s2/favicons?sz=128&domain=stripe.com'), true);
  assert.equal(extractVerifiedDomain('https://stripe.com/jobs/search?gh_jid=8358823'), 'stripe.com');
  assert.equal(extractVerifiedDomain('https://careers.datadoghq.com/detail/12345/'), 'datadoghq.com');
  assert.equal(extractVerifiedDomain('https://www.druva.com/why-druva/explore/careers/jobs/7727374002/'), 'druva.com');
  assert.equal(normalizeEmployerDomain('careers.example.co.uk'), 'example.co.uk');
});

test('extracts JSON-LD logo, description, founded year, employees, HQ, LinkedIn, and careers links cleanly', () => {
  const html = `
    <html>
      <head>
        <link rel="icon" href="/logo.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-icon.png" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "Acme Cloud",
            "description": "Cloud infrastructure tools for modern engineering teams.",
            "logo": "/assets/brand-logo.png",
            "industry": "Software",
            "foundingDate": "2018-04-12",
            "numberOfEmployees": { "@type": "QuantitativeValue", "minValue": 200, "maxValue": 500 },
            "address": { "@type": "PostalAddress", "addressLocality": "Bengaluru", "addressCountry": "India" },
            "sameAs": ["https://www.linkedin.com/company/acme-cloud/about"]
          }
        </script>
      </head>
      <body>
        <a href="/careers">Join us</a>
      </body>
    </html>
  `;
  const parsed = parseCompanyHtmlMetadata(html, 'https://acme.example.io/');
  assert.equal(parsed.logoUrl, 'https://acme.example.io/assets/brand-logo.png');
  assert.equal(parsed.logoSource, 'official_jsonld');
  assert.equal(parsed.description, 'Cloud infrastructure tools for modern engineering teams.');
  assert.equal(parsed.industry, 'Software');
  assert.equal(parsed.foundedYear, 2018);
  assert.equal(parsed.employeeSize, '200–500 employees');
  assert.equal(parsed.headquarters, 'Bengaluru, India');
  assert.equal(parsed.linkedinUrl, 'https://www.linkedin.com/company/acme-cloud');
  assert.equal(parsed.careersUrl, 'https://acme.example.io/careers');

  // SVG logos are rejected for Android React Native <Image> compatibility
  assert.equal(isRasterLogoUrl('https://acme.example.io/logo.svg'), false);
  assert.equal(isRasterLogoUrl('https://acme.example.io/logo.png'), true);
});
