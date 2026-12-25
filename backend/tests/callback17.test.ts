import { it } from 'node:test';
import assert from 'node:assert/strict';
import { googleReturn, oncePerCallback } from '../../MatchVerse/src/lib/oauthReturn';
it('accepts a single callback code and rejects wrong host, path, scheme, denial and ambiguous callbacks', () => {
  assert.equal(googleReturn('matchverse://auth?code=one'), 'one');
  for (const u of [
    'https://auth?code=a',
    'matchverse://auth.test?code=a',
    'matchverse://auth/other?code=a',
    'matchverse://auth?code=a&code=b',
    'matchverse://auth?error=access_denied&code=b',
    'matchverse://auth?code=a#token',
    'matchverse://auth?code=',
  ])
    assert.throws(() => googleReturn(u));
});
it('simultaneous native delivery shares a single exchange and a failed exchange permits a new code', async () => {
  let calls = 0;
  const exchange = oncePerCallback(async (code) => {
    calls++;
    if (code === 'bad') throw Error();
    return true;
  });
  assert.deepEqual(await Promise.all([exchange('bad'), exchange('bad')]), [false, false]);
  assert.equal(await exchange('new'), true);
  assert.equal(calls, 2);
});
