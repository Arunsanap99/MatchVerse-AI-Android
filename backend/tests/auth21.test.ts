import { it } from 'node:test';
import assert from 'node:assert/strict';
import { authMessage, digits, validCode } from '../../MatchVerse/src/lib/authMessages';
it('six-digit email codes preserve leading zeros and reject incorrect lengths', () => {
  assert.equal(digits('01 23-45'), '012345');
  assert.ok(validCode('012345'));
  for (const v of ['12345', '12345678', '12a456', '']) assert.ok(!validCode(v));
});
it('auth errors give actionable guidance without disclosing account records', () => {
  assert.match(authMessage({ code: 'invalid_credentials' }), /Google/);
  assert.match(authMessage({ status: 429 }), /wait/);
  assert.match(authMessage({ code: 'otp_expired' }), /expired/);
  assert.doesNotMatch(authMessage(new Error('private details')), /private details/);
});
