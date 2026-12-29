import assert from 'node:assert/strict';
import test from 'node:test';

import {
  looksNonEnglishJobText,
  translateToEnglishCached,
} from '../src/services/translation.js';

test('looksNonEnglishJobText detects German/Swedish/French titles and skips plain English', () => {
  assert.equal(looksNonEnglishJobText('Tekniker till serviceverkstad i Uppsala!'), true);
  assert.equal(looksNonEnglishJobText('Senior Software Engineer (m/w/d) – Vollzeit'), true);
  assert.equal(looksNonEnglishJobText('Senior Backend Engineer - India Remote'), false);
  assert.equal(looksNonEnglishJobText('AI Innovation Associate - Remote'), false);
});

test('translateToEnglishCached caches results and falls back gracefully without API key', async () => {
  let calls = 0;
  const mockFetch = (async () => {
    calls++;
    return new Response(
      JSON.stringify({
        candidates: [
          { content: { parts: [{ text: 'Service Workshop Technician in Uppsala' }] } },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const first = await translateToEnglishCached('Tekniker till serviceverkstad i Uppsala!', {
    apiKey: 'test-key',
    fetchFn: mockFetch,
  });
  const second = await translateToEnglishCached('Tekniker till serviceverkstad i Uppsala!', {
    apiKey: 'test-key',
    fetchFn: mockFetch,
  });

  assert.equal(first.translated, true);
  assert.equal(first.text, 'Service Workshop Technician in Uppsala');
  assert.equal(first.originalText, 'Tekniker till serviceverkstad i Uppsala!');
  assert.equal(second.text, 'Service Workshop Technician in Uppsala');
  assert.equal(calls, 1, 'second lookup must hit cache');

  const noKey = await translateToEnglishCached('Händig Linjetekniker till Uppsala!', { apiKey: '' });
  assert.equal(noKey.translated, false);
  assert.equal(noKey.text, 'Händig Linjetekniker till Uppsala!');
});
