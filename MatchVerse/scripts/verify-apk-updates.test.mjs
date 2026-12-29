import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXPECTED_UPDATE_URL,
  verifyApkUpdatesMetadata,
} from './verify-apk-updates.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const FP = '43e4327dcada7b45572766d34ae080292b3dd605';

test('verifyApkUpdatesMetadata resolves @string/expo_runtime_version resource reference', () => {
  const xmltree = `
    E: application (line=10)
      E: meta-data (line=12)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.EXPO_UPDATE_URL" (Raw: "${EXPECTED_UPDATE_URL}")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)="${EXPECTED_UPDATE_URL}" (Raw: "${EXPECTED_UPDATE_URL}")
      E: meta-data (line=14)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.EXPO_RUNTIME_VERSION" (Raw: "expo.modules.updates.EXPO_RUNTIME_VERSION")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)=@0x7f11005a
      E: meta-data (line=16)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY" (Raw: "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)="{\\"expo-channel-name\\":\\"production\\"}" (Raw: "{\\"expo-channel-name\\":\\"production\\"}")
  `.replace(/\\"/g, '"');
  // Fix JSON quotes in raw attribute for realistic aapt2 output:
  const realisticXml = xmltree.replace(
    'value(0x01010024)="{"expo-channel-name":"production"}" (Raw: "{"expo-channel-name":"production"}")',
    'value(0x01010024)=@0x7f11005b',
  );
  const resources = `
    resource 0x7f11005a string/expo_runtime_version
      () "${FP}"
    resource 0x7f11005b string/expo_updates_headers
      () "{\\"expo-channel-name\\":\\"production\\"}"
  `;

  const res = verifyApkUpdatesMetadata({
    xmltree: realisticXml,
    resourcesDump: resources,
    expectedRuntimeVersion: FP,
  });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.details.runtime.resolved, FP);
});

test('verifyApkUpdatesMetadata accepts literal Raw runtimeVersion and rejects mismatch', () => {
  const xmltree = `
    E: application (line=10)
      E: meta-data (line=12)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.EXPO_UPDATE_URL" (Raw: "expo.modules.updates.EXPO_UPDATE_URL")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)="${EXPECTED_UPDATE_URL}" (Raw: "${EXPECTED_UPDATE_URL}")
      E: meta-data (line=14)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.EXPO_RUNTIME_VERSION" (Raw: "expo.modules.updates.EXPO_RUNTIME_VERSION")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)="${FP}" (Raw: "${FP}")
      E: meta-data (line=16)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY" (Raw: "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)=@0x7f11005b
  `;
  const resources = `
    resource 0x7f11005b string/expo_updates_headers
      () "{\\"expo-channel-name\\":\\"production\\"}"
  `;

  assert.equal(
    verifyApkUpdatesMetadata({ xmltree, resourcesDump: resources, expectedRuntimeVersion: FP }).ok,
    true,
  );
  const bad = verifyApkUpdatesMetadata({
    xmltree,
    resourcesDump: resources,
    expectedRuntimeVersion: '0000000000000000000000000000000000000000',
  });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /EXPO_RUNTIME_VERSION mismatch/);
});

test('CI workflows never set GOOGLE_SERVICES_JSON relative to android/ (must resolve from MatchVerse/)', () => {
  for (const wf of ['deploy.yml', 'release.yml']) {
    const content = readFileSync(path.join(REPO_ROOT, '.github/workflows', wf), 'utf8');
    assert.equal(
      /GOOGLE_SERVICES_JSON:\s*\.\.\/google-services\.json/.test(content),
      false,
      `${wf} must not use ../google-services.json because app.config.js resolves relative to MatchVerse/`,
    );
    assert.equal(
      /GOOGLE_SERVICES_JSON:\s*\.\/google-services\.json/.test(content),
      true,
      `${wf} must use ./google-services.json`,
    );
  }
  const appConfig = readFileSync(path.join(REPO_ROOT, 'MatchVerse/app.config.js'), 'utf8');
  assert.match(appConfig, /path\.resolve\(__dirname,\s*google\)/);
  assert.equal(typeof require(path.join(REPO_ROOT, 'MatchVerse/app.config.js')), 'function');
});
