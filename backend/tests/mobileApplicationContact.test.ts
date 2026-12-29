import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveApplyTarget } from '../../MatchVerse/src/lib/directApply.js';

test('Android accepts direct verified recruitment channels with their actual labels', () => {
  for (const [url, label] of [['mailto:careers@acme.com', 'Email Apply'], ['tel:+919876543210', 'Contact HR']]) {
    const result = resolveApplyTarget({ applyUrl: url, applyUrlKind: 'direct' });
    assert.equal(result.url, url);
    assert.equal(result.label, label);
    assert.equal(result.kind, 'direct');
  }
});

test('Android rejects unverified, expired, aggregator, and malformed contact destinations', () => {
  for (const job of [
    { applyUrl: 'mailto:careers@acme.com' },
    { applyUrl: 'mailto:careers@hiredoor.in', applyUrlKind: 'direct' as const },
    { applyUrl: 'mailto:jobs%0a@acme.com', applyUrlKind: 'direct' as const },
    { applyUrl: 'tel:++919876543210', applyUrlKind: 'direct' as const },
    { applyUrl: 'tel:+919876543210', applyUrlKind: 'direct' as const, expiresAt: '2000-01-01' },
    { applyUrl: 'https://devsunite.com/jobs/test', applyUrlKind: 'direct' as const },
    { applyUrl: 'https://jobs.lever.co/acme/abc/apply', applyUrlKind: 'unavailable' as const },
  ]) assert.equal(resolveApplyTarget(job).kind, 'unavailable');
});
