import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isSensitiveRoute,
  OTA_BACKGROUND_APPLY_MS,
  OTA_CHECK_COOLDOWN_MS,
  shouldAutoApplyOnResume,
  shouldCheckForOta,
  shortUpdateRef,
} from '../src/lib/otaPolicy.ts';

test('gates OTA checks by platform, dev mode, enablement, emergency launch, concurrency, and cooldown', () => {
  const base = {
    platform: 'android',
    isDev: false,
    isEnabled: true,
    isEmergencyLaunch: false,
    inFlight: false,
    lastCheckAt: null,
    now: 1_000_000,
    force: false,
  };

  assert.equal(shouldCheckForOta(base), true);
  assert.equal(shouldCheckForOta({ ...base, platform: 'web' }), false);
  assert.equal(shouldCheckForOta({ ...base, platform: 'ios' }), false);
  assert.equal(shouldCheckForOta({ ...base, isDev: true }), false);
  assert.equal(shouldCheckForOta({ ...base, isEnabled: false }), false);
  assert.equal(shouldCheckForOta({ ...base, inFlight: true }), false);
  assert.equal(shouldCheckForOta({ ...base, isEmergencyLaunch: true }), false);
  assert.equal(shouldCheckForOta({ ...base, isEmergencyLaunch: true, force: true }), true);

  assert.equal(shouldCheckForOta({ ...base, lastCheckAt: base.now - 30_000 }), false);
  assert.equal(shouldCheckForOta({ ...base, lastCheckAt: base.now - OTA_CHECK_COOLDOWN_MS }), true);
  assert.equal(shouldCheckForOta({ ...base, lastCheckAt: base.now - 1_000, force: true }), true);
});

test('never auto-applies updates on sensitive form routes or short background switches', () => {
  assert.equal(isSensitiveRoute('/auth'), true);
  assert.equal(isSensitiveRoute('/apply/12345'), true);
  assert.equal(isSensitiveRoute('/messages/thread-1'), true);
  assert.equal(isSensitiveRoute('/checkout'), true);
  assert.equal(isSensitiveRoute('/edit-profile'), true);
  assert.equal(isSensitiveRoute(null), true);
  assert.equal(isSensitiveRoute('/home'), false);
  assert.equal(isSensitiveRoute('/jobs'), false);
  assert.equal(isSensitiveRoute('/app-update'), false);

  const base = {
    backgroundedAt: 1_000_000,
    now: 1_000_000 + OTA_BACKGROUND_APPLY_MS,
    pathname: '/home',
    updateReady: true,
    pendingUpdateId: 'new-update-id',
    currentUpdateId: 'old-update-id',
    alreadyAttemptedId: null,
    isEmergencyLaunch: false,
  };

  assert.equal(shouldAutoApplyOnResume(base), true);
  assert.equal(shouldAutoApplyOnResume({ ...base, now: base.backgroundedAt + 60_000 }), false);
  assert.equal(shouldAutoApplyOnResume({ ...base, pathname: '/auth' }), false);
  assert.equal(shouldAutoApplyOnResume({ ...base, pathname: '/apply/job-1' }), false);
  assert.equal(shouldAutoApplyOnResume({ ...base, updateReady: false }), false);
  assert.equal(shouldAutoApplyOnResume({ ...base, pendingUpdateId: 'old-update-id' }), false);
  assert.equal(shouldAutoApplyOnResume({ ...base, alreadyAttemptedId: 'new-update-id' }), false);
  assert.equal(shouldAutoApplyOnResume({ ...base, isEmergencyLaunch: true }), false);
});

test('formats short update references safely', () => {
  assert.equal(shortUpdateRef('4364634885457e41b1922ab7e8a40f55081ff7f7', 10), '4364634885');
  assert.equal(shortUpdateRef(null), 'none');
});
