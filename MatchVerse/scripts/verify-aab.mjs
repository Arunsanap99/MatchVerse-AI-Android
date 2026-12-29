import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const DEBUG_CERT_SHA256 =
  'fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c';

function normalizeDigest(value) {
  return String(value ?? '')
    .replace(/:/g, '')
    .trim()
    .toLowerCase();
}

export function extractSha256FromKeytool(output) {
  const match = String(output ?? '').match(/SHA-?256:\s*([0-9A-Fa-f:]{64,95})/);
  return match ? normalizeDigest(match[1]) : null;
}

export function parseCertValidity(output, nowMs = Date.now()) {
  const m = String(output ?? '').match(/Valid from:\s*(.+?)\s+until:\s*(.+)/i);
  if (!m) return { ok: false, error: 'Could not parse certificate validity window from keytool output' };
  const normalizeDate = (s) =>
    s
      .replace(/\bUTC\b/i, 'GMT')
      .replace(/\bIST\b/i, 'GMT+05:30')
      .trim();
  const from = Date.parse(normalizeDate(m[1]));
  const until = Date.parse(normalizeDate(m[2]));
  if (Number.isNaN(from) || Number.isNaN(until)) {
    return { ok: false, error: `Unparseable certificate validity dates: ${m[1]} -> ${m[2]}` };
  }
  if (nowMs < from) return { ok: false, error: `Certificate is not yet valid: ${m[1]}` };
  if (nowMs > until) return { ok: false, error: `Certificate is expired: ${m[2]}` };
  return { ok: true, from: m[1].trim(), until: m[2].trim() };
}

function runTool(cmd, args, options = {}) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    });
    return { ok: true, code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.status === 'number' ? err.status : 1,
      stdout: String(err?.stdout ?? ''),
      stderr: String(err?.stderr ?? ''),
    };
  }
}

/**
 * Cryptographically verify a signed Android App Bundle (.aab) using the configured
 * upload keystore alias as an explicit single-certificate truststore.
 *
 * Unlike bare `jarsigner -verify -strict` (which flags every valid self-signed Android
 * upload key with exit code 4), importing the expected upload certificate into a temporary
 * truststore lets `jarsigner` strictly verify signature integrity, entry coverage, and
 * certificate trust with zero keyword regex heuristics.
 */
export function verifySignedAab({
  aabPath,
  keystorePath,
  keystorePassword,
  keyAlias,
  expectedCertSha256,
  keytoolBin = 'keytool',
  jarsignerBin = 'jarsigner',
  nowMs = Date.now(),
}) {
  if (!existsSync(aabPath)) {
    return { ok: false, error: `AAB file not found: ${aabPath}` };
  }
  if (!existsSync(keystorePath)) {
    return { ok: false, error: `Keystore file not found: ${keystorePath}` };
  }

  const workDir = mkdtempSync(path.join(tmpdir(), 'mv-aab-verify-'));
  const certPemPath = path.join(workDir, 'upload.pem');
  const truststorePath = path.join(workDir, 'trust.jks');
  const trustPass = 'mv-trust-ephemeral-1234';

  try {
    // 1. Export public certificate from expected upload keystore alias
    const exp = runTool(keytoolBin, [
      '-exportcert',
      '-rfc',
      '-keystore',
      keystorePath,
      '-storepass',
      keystorePassword,
      '-alias',
      keyAlias,
      '-file',
      certPemPath,
    ]);
    if (!exp.ok) {
      return {
        ok: false,
        error: `Failed to export cert for alias "${keyAlias}" from keystore: ${exp.stderr || exp.stdout}`,
      };
    }

    // 2. Compute expected SHA-256 directly from the exported upload certificate
    const ksCertRes = runTool(keytoolBin, ['-printcert', '-file', certPemPath]);
    if (!ksCertRes.ok) {
      return { ok: false, error: `Failed to read exported upload certificate: ${ksCertRes.stderr || ksCertRes.stdout}` };
    }
    const keystoreDigest = extractSha256FromKeytool(ksCertRes.stdout);
    if (!keystoreDigest) {
      return { ok: false, error: 'Could not extract SHA-256 fingerprint from configured upload keystore' };
    }

    // 3. Import ONLY that certificate into a fresh temporary truststore
    const imp = runTool(keytoolBin, [
      '-importcert',
      '-noprompt',
      '-alias',
      'trusted-upload-key',
      '-file',
      certPemPath,
      '-keystore',
      truststorePath,
      '-storepass',
      trustPass,
      '-storetype',
      'PKCS12',
    ]);
    if (!imp.ok) {
      return { ok: false, error: `Failed to create temporary truststore: ${imp.stderr || imp.stdout}` };
    }

    // 4. Verify the AAB strictly against the explicit truststore (no exit-code-4 suppression!)
    const js = runTool(jarsignerBin, [
      '-verify',
      '-strict',
      '-keystore',
      truststorePath,
      '-storepass',
      trustPass,
      '-certs',
      aabPath,
    ]);
    const jsOutput = `${js.stdout}\n${js.stderr}`.trim();
    if (!js.ok) {
      // Allow ONLY jarsigner's JarFile/JarInputStream POSIX attribute warning (exit 0) or
      // print complete diagnostics when failing. Self-signed is now trusted via truststore.
      return {
        ok: false,
        error: `jarsigner -verify -strict failed (exit ${js.code})`,
        jarsignerExitCode: js.code,
        jarsignerOutput: jsOutput,
      };
    }

    // 5. Inspect actual signer certificate embedded in the AAB
    const aabCertRes = runTool(keytoolBin, ['-printcert', '-jarfile', aabPath]);
    if (!aabCertRes.ok) {
      return { ok: false, error: `keytool -printcert -jarfile failed: ${aabCertRes.stderr || aabCertRes.stdout}` };
    }
    const aabDigest = extractSha256FromKeytool(aabCertRes.stdout);
    if (!aabDigest) {
      return { ok: false, error: 'Could not extract SHA-256 fingerprint from AAB signer certificate' };
    }
    if (aabDigest === DEBUG_CERT_SHA256) {
      return { ok: false, error: 'AAB is signed with the Android Debug certificate' };
    }
    if (aabDigest !== keystoreDigest) {
      return {
        ok: false,
        error: `AAB certificate (${aabDigest}) does not match configured upload keystore alias (${keystoreDigest})`,
      };
    }
    if (expectedCertSha256) {
      const pinned = normalizeDigest(expectedCertSha256);
      if (aabDigest !== pinned) {
        return {
          ok: false,
          error: `AAB certificate (${aabDigest}) does not match pinned expected cert (${pinned})`,
        };
      }
    }

    // 6. Validate certificate validity window
    const validity = parseCertValidity(aabCertRes.stdout, nowMs);
    if (!validity.ok) {
      return { ok: false, error: validity.error };
    }

    const fileBytes = readFileSync(aabPath);
    const sha256 = createHash('sha256').update(fileBytes).digest('hex');

    return {
      ok: true,
      sha256,
      sizeBytes: statSync(aabPath).size,
      certSha256: aabDigest,
      validFrom: validity.from,
      validUntil: validity.until,
      jarsignerExitCode: js.code,
      jarsignerOutput: jsOutput,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function getArg(name) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('verify-aab.mjs')) {
  const aabPath = getArg('--aab');
  const keystorePath = getArg('--keystore') ?? process.env.MV_KEYSTORE_PATH;
  const keystorePassword = process.env.MV_KEYSTORE_PASSWORD;
  const keyAlias = getArg('--alias') ?? process.env.MV_KEY_ALIAS;
  const expectedCertSha256 =
    getArg('--expected-cert') ??
    process.env.PLAY_UPLOAD_CERT_SHA256 ??
    process.env.ANDROID_SIGNING_CERT_SHA256;

  if (!aabPath || !keystorePath || !keystorePassword || !keyAlias) {
    console.error(
      'Usage: node scripts/verify-aab.mjs --aab <path> --keystore <path> --alias <alias> (env: MV_KEYSTORE_PASSWORD)',
    );
    process.exit(1);
  }

  const res = verifySignedAab({
    aabPath,
    keystorePath,
    keystorePassword,
    keyAlias,
    expectedCertSha256,
  });
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) {
    console.error(`::error::${res.error}`);
    process.exit(1);
  }
}
