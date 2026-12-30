import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localizeSalary } from '../src/lib/salaryFormat.ts';

const SAMPLE_FX = {
  base: 'INR',
  rates: {
    INR: 1,
    USD: 0.0108,
    CAD: 0.0155,
    EUR: 0.01,
    GBP: 0.0084,
    PEN: 0.0376,
    PHP: 0.62,
  },
  provider: 'Frankfurter (ECB) + ExchangeRate-API',
  date: '2026-12-28',
  fetchedAt: '2026-12-28T11:00:00Z',
  stale: false,
};

test('formats INR salaries using Indian digit grouping without marking approximate', () => {
  const res = localizeSalary('INR 7000000 - 10000000 / year', SAMPLE_FX);
  assert.ok(res);
  assert.equal(res.display, '₹70,00,000 – ₹1,00,00,000 / year');
  assert.equal(res.isConverted, false);
  assert.equal(res.isApproximate, false);

  const lpa = localizeSalary('10-15 LPA', SAMPLE_FX);
  assert.ok(lpa);
  assert.equal(lpa.display, '₹10,00,000 – ₹15,00,000 / year');

  const stipend = localizeSalary('Stipend: ₹25,000 / month', SAMPLE_FX);
  assert.ok(stipend);
  assert.equal(stipend.display, 'Stipend: ₹25,000 / month');
});

test('converts compact ATS foreign currency formats to approximate INR and preserves original', () => {
  const cad = localizeSalary('CAD74675-100000', SAMPLE_FX);
  assert.ok(cad);
  assert.equal(cad.currency, 'CAD');
  assert.equal(cad.isConverted, true);
  assert.equal(cad.isApproximate, true);
  assert.match(cad.display, /^Approx\. ₹48,17,742 – ₹64,51,613$/);
  assert.equal(cad.originalFormatted, 'CA$74,675 – CA$100,000');

  const pen = localizeSalary('PEN1130-1130', SAMPLE_FX);
  assert.ok(pen);
  assert.equal(pen.currency, 'PEN');
  assert.equal(pen.isConverted, true);
  assert.equal(pen.originalFormatted, 'PEN 1,130');
  assert.match(pen.display, /^Approx\. ₹30,053$/);

  const usd = localizeSalary('$80,000 - $120,000 / year', SAMPLE_FX, { country: 'United States' });
  assert.ok(usd);
  assert.equal(usd.currency, 'USD');
  assert.match(usd.display, /^Approx\. ₹74,07,407 – ₹1,11,11,111 \/ year$/);
  assert.equal(usd.originalFormatted, 'US$80,000 – US$120,000 / year');

  const cadDollar = localizeSalary('$70,000 - $90,000 / year', SAMPLE_FX, { country: 'Canada' });
  assert.ok(cadDollar);
  assert.equal(cadDollar.currency, 'CAD');
});

test('never fakes ₹ conversion when FX rates are missing and never invents empty salaries', () => {
  assert.equal(localizeSalary(null, SAMPLE_FX), null);
  assert.equal(localizeSalary('   ', SAMPLE_FX), null);

  const noFx = localizeSalary('USD107924-131649', null);
  assert.ok(noFx);
  assert.equal(noFx.isConverted, false);
  assert.equal(noFx.missingRate, true);
  assert.equal(noFx.display, 'US$107,924 – US$131,649');
  assert.ok(!noFx.display.includes('₹'));

  const unknownCurrency = localizeSalary('ZZZ 50000', SAMPLE_FX);
  assert.ok(unknownCurrency);
  assert.equal(unknownCurrency.display, 'ZZZ 50000');
});

test('expands K/M suffixes and trailing (Expected) qualifiers cleanly', () => {
  const usdK = localizeSalary('$266K - $445K', SAMPLE_FX, { location: 'San Francisco' });
  assert.ok(usdK);
  assert.equal(usdK.isConverted, true);
  assert.equal(usdK.currency, 'USD');
  assert.equal(usdK.originalFormatted, 'US$266,000 – US$445,000');
  assert.match(usdK.display, /^Approx\. ₹/);

  const cadK = localizeSalary('CA$196.8K - CA$270.6K', SAMPLE_FX, { location: 'Toronto' });
  assert.ok(cadK);
  assert.equal(cadK.isConverted, true);
  assert.equal(cadK.currency, 'CAD');
  assert.equal(cadK.originalFormatted, 'CA$196,800 – CA$270,600');
  assert.match(cadK.display, /^Approx\. ₹/);

  const lpa = localizeSalary('₹15-30 LPA (Expected)', SAMPLE_FX, { country: 'IN', location: 'Bangalore' });
  assert.ok(lpa);
  assert.equal(lpa.isConverted, false);
  assert.equal(lpa.display, '₹15,00,000 – ₹30,00,000 / year');

  const shortLakh = localizeSalary('₹15L - ₹30L', SAMPLE_FX, { location: 'Bengaluru' });
  assert.ok(shortLakh);
  assert.equal(shortLakh.isConverted, false);
  assert.equal(shortLakh.display, '₹15,00,000 – ₹30,00,000 / year');

  const lacRange = localizeSalary('₹10 Lac - ₹18 Lac', SAMPLE_FX, { location: 'Pune' });
  assert.ok(lacRange);
  assert.equal(lacRange.isConverted, false);
  assert.equal(lacRange.display, '₹10,00,000 – ₹18,00,000 / year');
});
