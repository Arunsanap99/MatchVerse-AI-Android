import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const appConfigFn = require(path.join(REPO_ROOT, 'MatchVerse/app.config.js'));
const appJson = require(path.join(REPO_ROOT, 'MatchVerse/app.json'));

test('app.config.js strips REQUEST_INSTALL_PACKAGES only in play_store distribution', () => {
  const prev = process.env.EXPO_PUBLIC_DISTRIBUTION;
  const prevGoogle = process.env.GOOGLE_SERVICES_JSON;
  delete process.env.GOOGLE_SERVICES_JSON;
  try {
    process.env.EXPO_PUBLIC_DISTRIBUTION = 'play_store';
    const playCfg = appConfigFn({ config: appJson.expo });
    assert.equal(playCfg.extra.distribution, 'play_store');
    assert.equal(playCfg.android.permissions.includes('android.permission.REQUEST_INSTALL_PACKAGES'), false);

    delete process.env.EXPO_PUBLIC_DISTRIBUTION;
    const ghCfg = appConfigFn({ config: appJson.expo });
    assert.equal(ghCfg.extra.distribution, 'github');
    assert.equal(ghCfg.android.permissions.includes('android.permission.REQUEST_INSTALL_PACKAGES'), true);
  } finally {
    if (prev === undefined) delete process.env.EXPO_PUBLIC_DISTRIBUTION;
    else process.env.EXPO_PUBLIC_DISTRIBUTION = prev;
    if (prevGoogle === undefined) delete process.env.GOOGLE_SERVICES_JSON;
    else process.env.GOOGLE_SERVICES_JSON = prevGoogle;
  }
});

test('play-store-aab.yml builds signed bundleRelease without auto-publishing or touching GitHub releases', () => {
  const wf = readFileSync(path.join(REPO_ROOT, '.github/workflows/play-store-aab.yml'), 'utf8');
  assert.match(wf, /:app:bundleRelease/);
  assert.match(wf, /EXPO_PUBLIC_DISTRIBUTION:\s*play_store/);
  assert.match(wf, /GOOGLE_SERVICES_JSON:\s*\.\/google-services\.json/);
  assert.match(wf, /escapeAndroidString/);
  assert.match(wf, /REQUEST_INSTALL_PACKAGES/);
  assert.match(wf, /actions\/upload-artifact/);
  assert.equal(/gh release create/.test(wf), false, 'Play Store AAB workflow must never create GitHub releases');
  assert.equal(/play\.googleapis\.com/.test(wf), false, 'Must not auto-publish to Google Play');
  assert.equal(/af1da67850ed9a4cedd57bfd976089dd991e258c/.test(wf), false, 'Must not use invalid setup-gradle SHA');
  assert.match(wf, /actions\/setup-java@cf277c60eb25467037889841efdb72551f06f6c3/);
  assert.match(wf, /actions\/cache@0057852bfaa89a56745cba8c7296529d2fc39830/);
  assert.match(wf, /jarsigner -verify -strict -certs/);
  assert.match(wf, /self-signed/);
  assert.match(wf, /keytool -list -v -keystore/);
  assert.match(wf, /Certificate validity verified/);
  assert.match(wf, /DEBUG_CERT_SHA256/);
});
