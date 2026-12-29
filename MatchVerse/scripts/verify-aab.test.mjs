import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { verifySignedAab } from './verify-aab.mjs';

function hasJdkTools() {
  try {
    execFileSync('keytool', ['-help'], { stdio: 'ignore' });
    execFileSync('jarsigner', ['-help'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeKeystore(dir, name, alias, pass) {
  const ks = path.join(dir, name);
  execFileSync(
    'keytool',
    [
      '-genkeypair',
      '-v',
      '-keystore',
      ks,
      '-storetype',
      'PKCS12',
      '-storepass',
      pass,
      '-keypass',
      pass,
      '-alias',
      alias,
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '365',
      '-dname',
      'CN=MatchVerse Test, O=MatchVerse, C=IN',
    ],
    { stdio: 'ignore' },
  );
  return ks;
}

function makeJar(dir, name, entries) {
  const jarPath = path.join(dir, name);
  const srcDir = path.join(dir, `${name}-src`);
  const cmdArgs = ['cf', jarPath];
  for (const [rel, content] of Object.entries(entries)) {
    const full = path.join(srcDir, rel);
    execFileSync(process.platform === 'win32' ? 'powershell.exe' : 'mkdir', process.platform === 'win32'
      ? ['-NoProfile', '-Command', `New-Item -ItemType Directory -Force -Path '${path.dirname(full)}' | Out-Null`]
      : ['-p', path.dirname(full)], { stdio: 'ignore' });
    writeFileSync(full, content, 'utf8');
    cmdArgs.push('-C', srcDir, rel);
  }
  execFileSync('jar', cmdArgs, { stdio: 'ignore' });
  return jarPath;
}

test('verifySignedAab passes valid self-signed bundle, rejects tampered bundle and wrong signing key', { skip: !hasJdkTools() }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mv-aab-test-'));
  try {
    const pass = 'TestPass!12345';
    const goodKs = makeKeystore(dir, 'upload.jks', 'upload', pass);
    const wrongKs = makeKeystore(dir, 'wrong.jks', 'other', pass);

    const aab = makeJar(dir, 'app-release.aab', {
      'base/manifest/AndroidManifest.xml': 'manifest-v1',
      'BundleConfig.pb': 'bundle-config',
    });
    execFileSync(
      'jarsigner',
      ['-keystore', goodKs, '-storepass', pass, '-keypass', pass, '-signedjar', aab, aab, 'upload'],
      { stdio: 'ignore' },
    );

    // 1. Valid self-signed bundle verified against its own explicit truststore -> PASS
    const okRes = verifySignedAab({
      aabPath: aab,
      keystorePath: goodKs,
      keystorePassword: pass,
      keyAlias: 'upload',
    });
    assert.equal(okRes.ok, true, JSON.stringify(okRes));
    assert.match(okRes.certSha256, /^[0-9a-f]{64}$/);
    assert.match(okRes.sha256, /^[0-9a-f]{64}$/);

    // 2. Wrong keystore -> FAIL
    const wrongRes = verifySignedAab({
      aabPath: aab,
      keystorePath: wrongKs,
      keystorePassword: pass,
      keyAlias: 'other',
    });
    assert.equal(wrongRes.ok, false);

    // 3. Pinned SHA-256 mismatch -> FAIL
    const pinFail = verifySignedAab({
      aabPath: aab,
      keystorePath: goodKs,
      keystorePassword: pass,
      keyAlias: 'upload',
      expectedCertSha256: '0000000000000000000000000000000000000000000000000000000000000000',
    });
    assert.equal(pinFail.ok, false);

    // 4. Tampered bundle (overwrite entry after signing) -> FAIL
    const tamperDir = path.join(dir, 'tamper');
    writeFileSync(path.join(dir, 'BundleConfig.pb'), 'TAMPERED-CONTENT', 'utf8');
    execFileSync('jar', ['uf', aab, '-C', dir, 'BundleConfig.pb'], { stdio: 'ignore' });
    const tamperRes = verifySignedAab({
      aabPath: aab,
      keystorePath: goodKs,
      keystorePassword: pass,
      keyAlias: 'upload',
    });
    assert.equal(tamperRes.ok, false);
    assert.ok(tamperDir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
