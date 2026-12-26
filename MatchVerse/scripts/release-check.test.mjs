import {test} from 'node:test';
import assert from 'node:assert/strict';
import {availableRelease} from '../src/lib/releases.ts';

const current = 9;
const next = {
  version: '1.0.1', code: 10, minimum: 9, notes: 'Test only',
  url: 'https://example.invalid/test.apk', sha256: 'a'.repeat(64)
};
test('APK update requires a strictly newer code and a valid minimum', () => {
  assert.equal(availableRelease(next, current), true);
  for (const code of [8, 9, 9.5, NaN]) assert.equal(availableRelease({...next, code}, current), false);
  for (const minimum of [0, 11, NaN]) assert.equal(availableRelease({...next, minimum}, current), false);
  assert.equal(availableRelease(next, 0), false);
});
test('APK update rejects invalid digest and unsafe download addresses', () => {
  for (const sha256 of ['', '0'.repeat(63), 'z'.repeat(64)]) {
    assert.equal(availableRelease({...next, sha256}, current), false);
  }
  for (const url of ['http://example.invalid/a.apk', 'file:///a.apk', 'https://user@example.invalid/a.apk', 'https://example.invalid/a.apk#fragment']) {
    assert.equal(availableRelease({...next, url}, current), false);
  }
});
