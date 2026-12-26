import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGreenhouse } from '../src/services/ingestion/adapters/chromiumBoard.js';
import { fetchSmartRecruitersBoard, fetchWorkableBoard } from '../src/services/ingestion/adapters/ats.js';

test('browser adapter refuses unrelated URLs before launching a browser', async () => {
  for (const url of ['https://example.invalid/jobs','https://boards-api.greenhouse.io/private','https://boards-api.greenhouse.io/v1/boards/example/jobs?next=https://example.invalid']) {
    await assert.rejects(readGreenhouse(url), /Unrecognized board endpoint/);
  }
});
test('SmartRecruiters handles over 25 pages without a country restriction', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const params = new URL(url).searchParams;
    assert.equal(params.has('country'), false);
    assert.equal(Number(params.get('offset')), calls * 100);
    const base = calls++ * 100;
    const content = Array.from({ length: Math.min(100, 2501 - base) }, (_, i) => ({
      company: {identifier:'fixture'}, id: String(100000000000 + base + i), location: {country:'gb'},
    }));
    return Response.json({totalFound:2501,content});
  });
  const rows = await fetchSmartRecruitersBoard('fixture');
  assert.equal(rows.length, 2501);
  assert.equal(calls, 26);
  assert.equal(rows[0].country, 'gb');
});
test('Workable preserves international locations and rejects unapproved URLs', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({jobs:[
    {country:'Canada',shortcode:'abc',url:'https://apply.workable.com/j/abc'},
    {country:'Canada',shortcode:'def',url:'https://example.invalid/j/def'}
  ]}));
  const rows = await fetchWorkableBoard('fixture');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].country, 'Canada');
});
