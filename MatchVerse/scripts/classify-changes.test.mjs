import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeAppJsonDiff,
  analyzePackageJsonDiff,
  classifyChangedFiles,
  decideFinalDeployment,
} from './classify-changes.mjs';

const BASE_APP = {
  expo: {
    name: 'MatchVerse',
    version: '1.0.0',
    scheme: 'matchverse',
    icon: './assets/mv-icon.png',
    runtimeVersion: { policy: 'fingerprint' },
    updates: { url: 'https://u.expo.dev/efa3e35b-ea91-4c67-9d19-b145d88668aa', checkAutomatically: 'ON_LOAD' },
    android: {
      package: 'ai.matchverse.careers',
      versionCode: 15,
      permissions: ['android.permission.REQUEST_INSTALL_PACKAGES'],
      adaptiveIcon: {
        foregroundImage: './assets/mv-foreground.png',
        monochromeImage: './assets/mv-monochrome.png',
      },
    },
    plugins: ['expo-router', ['expo-splash-screen', { image: './assets/mv-splash.png' }], './with-match-tools.js'],
  },
};

const BASE_PKG = {
  dependencies: {
    expo: '~58.1.5',
    'expo-updates': '~58.0.25',
    'react-native': '0.88.2',
    zustand: '^5.1.1',
  },
  devDependencies: {
    eslint: '^9.0.0',
    typescript: '~6.0.3',
  },
};

const ACTIVE_RV = '4364634885457e41b1922ab7e8a40f55081ff7f7';
const NEW_RV = '1111111111111111111111111111111111111111';

test('skips OTA and APK for backend-only, admin-only, supabase-only, and docs changes', () => {
  const result = classifyChangedFiles([
    'backend/src/routes/admin.routes.ts',
    'backend/tests/release.test.ts',
    'admin/src/App.tsx',
    'docs/privacy.html',
    'README.md',
    'render.yaml',
    'MatchVerse/supabase/migrations/0026_example.sql',
  ]);
  assert.equal(result.actionHint, 'skip');
  assert.equal(result.hasMobileChanges, false);
  assert.equal(result.hasScriptChanges, false);
});

test('validates scripts without deploying when only workflows or helper scripts change', () => {
  const result = classifyChangedFiles([
    '.github/workflows/deploy.yml',
    'MatchVerse/scripts/classify-changes.mjs',
  ]);
  assert.equal(result.actionHint, 'validate-only');
  assert.equal(result.hasMobileChanges, false);
  assert.equal(result.hasScriptChanges, true);
});

test('detects mobile JS, TS, UI, and non-native asset changes as OTA candidates', () => {
  const result = classifyChangedFiles([
    'MatchVerse/src/app/home.tsx',
    'MatchVerse/src/providers/OtaUpdateProvider.tsx',
    'MatchVerse/assets/fonts/PlusJakartaSans_400Regular.ttf',
    'backend/src/server.ts',
  ]);
  assert.equal(result.actionHint, 'ota-candidate');
  assert.equal(result.hasMobileChanges, true);
  assert.equal(result.forceNativeReasons.length, 0);
});

test('detects native icon/splash assets and native config plugins as draft APK builds', () => {
  for (const file of [
    'MatchVerse/assets/mv-icon.png',
    'MatchVerse/assets/mv-splash.png',
    'MatchVerse/native/MatchTools.kt',
    'MatchVerse/with-match-tools.js',
    'MatchVerse/fingerprint.config.js',
    'MatchVerse/app.config.js',
    'MatchVerse/eas.json',
    '.easignore',
  ]) {
    const result = classifyChangedFiles([file], { nextAppJson: BASE_APP });
    assert.equal(result.actionHint, 'apk-draft', `Expected apk-draft for ${file}`);
    assert.ok(result.forceNativeReasons.length > 0);
  }
});

test('detects Android permission and SDK changes in app.json', () => {
  const withPerm = structuredClone(BASE_APP);
  withPerm.expo.android.permissions.push('android.permission.CAMERA');
  const permDiff = analyzeAppJsonDiff(BASE_APP, withPerm);
  assert.equal(permDiff.isNative, true);
  assert.ok(permDiff.reasons.some((r) => r.includes('permissions')));

  const withSdk = structuredClone(BASE_APP);
  withSdk.expo.sdkVersion = '59.0.0';
  const sdkDiff = analyzeAppJsonDiff(BASE_APP, withSdk);
  assert.equal(sdkDiff.isNative, true);
  assert.ok(sdkDiff.reasons.some((r) => r.includes('sdkVersion')));
});

test('distinguishes pure JS package updates from native dependency changes', () => {
  const jsOnly = structuredClone(BASE_PKG);
  jsOnly.dependencies.zustand = '^5.2.0';
  const jsDiff = analyzePackageJsonDiff(BASE_PKG, jsOnly);
  assert.equal(jsDiff.isNative, false);
  assert.equal(jsDiff.needsFingerprintCheck, true);

  const nativeAdded = structuredClone(BASE_PKG);
  nativeAdded.dependencies['expo-camera'] = '~58.0.0';
  const nativeDiff = analyzePackageJsonDiff(BASE_PKG, nativeAdded);
  assert.equal(nativeDiff.isNative, true);
  assert.ok(nativeDiff.reasons.some((r) => r.includes('expo-camera')));

  const classified = classifyChangedFiles(['MatchVerse/package.json', 'MatchVerse/package-lock.json'], {
    prevPackageJson: BASE_PKG,
    nextPackageJson: jsOnly,
  });
  assert.equal(classified.actionHint, 'ota-candidate');
});

test('decides final action from runtime fingerprint comparison and blocks incompatible OTA', () => {
  assert.equal(
    decideFinalDeployment({
      actionHint: 'ota-candidate',
      computedFingerprint: ACTIVE_RV,
      activeRuntimeVersion: ACTIVE_RV,
    }).action,
    'ota',
  );

  assert.equal(
    decideFinalDeployment({
      actionHint: 'ota-candidate',
      computedFingerprint: NEW_RV,
      activeRuntimeVersion: ACTIVE_RV,
    }).action,
    'apk-draft',
  );

  assert.equal(
    decideFinalDeployment({
      actionHint: 'ota-candidate',
      computedFingerprint: NEW_RV,
      activeRuntimeVersion: ACTIVE_RV,
      forceMode: 'ota-only',
    }).action,
    'error',
  );

  assert.equal(
    decideFinalDeployment({
      actionHint: 'ota-candidate',
      computedFingerprint: ACTIVE_RV,
      activeRuntimeVersion: '',
    }).action,
    'error',
  );
});
