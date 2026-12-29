import { readFileSync } from 'node:fs';

export const EXPECTED_UPDATE_URL = 'https://u.expo.dev/efa3e35b-ea91-4c67-9d19-b145d88668aa';
export const EXPECTED_CHANNEL = 'production';

function unescapeAaptString(value) {
  return value.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

/**
 * Parse <meta-data android:name="..." android:value="..."/> entries from
 * `aapt2 dump xmltree <apk> --file AndroidManifest.xml`.
 */
export function parseManifestMetaData(xmltree) {
  const result = new Map();
  const lines = String(xmltree ?? '').split(/\r?\n/);
  let inMeta = false;
  let metaIndent = -1;
  let currentName = null;
  let currentValue = null;

  const flush = () => {
    if (currentName !== null) {
      result.set(currentName, currentValue);
    }
    currentName = null;
    currentValue = null;
  };

  for (const line of lines) {
    const indent = line.search(/\S/);
    if (indent === -1) continue;

    if (inMeta && indent <= metaIndent) {
      flush();
      inMeta = false;
    }

    if (/^\s*E:\s+meta-data\b/.test(line)) {
      if (inMeta) flush();
      inMeta = true;
      metaIndent = indent;
      continue;
    }

    if (!inMeta) continue;

    const nameMatch = line.match(/android:name\(0x[0-9a-f]+\)="((?:\\.|[^"\\])*)"/i);
    if (nameMatch) {
      currentName = unescapeAaptString(nameMatch[1]);
      continue;
    }

    const rawMatch = line.match(/android:value\(0x[0-9a-f]+\)=.*?\(Raw:\s*"((?:\\.|[^"\\])*)"\)/i);
    if (rawMatch) {
      currentValue = unescapeAaptString(rawMatch[1]);
      continue;
    }

    const resRefMatch = line.match(/android:value\(0x[0-9a-f]+\)=@(0x[0-9a-f]+)/i);
    if (resRefMatch) {
      currentValue = `@${resRefMatch[1].toLowerCase()}`;
      continue;
    }

    const strMatch = line.match(/android:value\(0x[0-9a-f]+\)="((?:\\.|[^"\\])*)"/i);
    if (strMatch) {
      currentValue = unescapeAaptString(strMatch[1]);
    }
  }

  if (inMeta) flush();
  return result;
}

/**
 * Resolve an Android resource ID (e.g. "@0x7f11005a") from
 * `aapt2 dump resources <apk>`.
 */
export function resolveResourceString(resourcesDump, resRef) {
  if (typeof resRef !== 'string' || !resRef.startsWith('@0x')) return resRef;
  const targetId = resRef.slice(1).toLowerCase();
  const lines = String(resourcesDump ?? '').split(/\r?\n/);
  let inTarget = false;

  for (const line of lines) {
    const header = line.match(/^\s*resource\s+(0x[0-9a-f]+)\s+/i);
    if (header) {
      inTarget = header[1].toLowerCase() === targetId;
      continue;
    }
    if (!inTarget) continue;
    // Match from the opening quote after `(...)` to the FINAL quote on the line so
    // real `aapt2 dump resources` output with unescaped internal quotes like
    // `() "{"expo-channel-name":"production"}"` is not truncated at `{`.
    const valMatch = line.match(/^\s*\([^)]*\)\s+"(.*)"\s*$/);
    if (valMatch) {
      return unescapeAaptString(valMatch[1]);
    }
  }

  return null;
}

export function resolveMetaValue(meta, resourcesDump, key) {
  const raw = meta.get(key) ?? null;
  if (!raw) return { raw: null, resolved: null };
  if (raw.startsWith('@0x')) {
    return { raw, resolved: resolveResourceString(resourcesDump, raw) };
  }
  return { raw, resolved: raw };
}

export function verifyApkUpdatesMetadata({
  xmltree,
  resourcesDump,
  expectedRuntimeVersion,
  expectedUpdateUrl = EXPECTED_UPDATE_URL,
  expectedChannel = EXPECTED_CHANNEL,
}) {
  const errors = [];
  const meta = parseManifestMetaData(xmltree);

  const url = resolveMetaValue(meta, resourcesDump, 'expo.modules.updates.EXPO_UPDATE_URL');
  const runtime = resolveMetaValue(meta, resourcesDump, 'expo.modules.updates.EXPO_RUNTIME_VERSION');
  const headers = resolveMetaValue(meta, resourcesDump, 'expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY');

  if (url.resolved !== expectedUpdateUrl) {
    errors.push(`EXPO_UPDATE_URL mismatch (raw=${url.raw}, resolved=${url.resolved}, expected=${expectedUpdateUrl})`);
  }

  if (!expectedRuntimeVersion || runtime.resolved !== expectedRuntimeVersion) {
    errors.push(
      `EXPO_RUNTIME_VERSION mismatch (raw=${runtime.raw}, resolved=${runtime.resolved}, expected=${expectedRuntimeVersion})`,
    );
  }

  if (!headers.resolved) {
    errors.push(`Missing UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY (raw=${headers.raw})`);
  } else {
    try {
      const parsed = JSON.parse(headers.resolved);
      if (parsed?.['expo-channel-name'] !== expectedChannel) {
        errors.push(
          `UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY channel mismatch (actual=${parsed?.['expo-channel-name']}, expected=${expectedChannel})`,
        );
      }
    } catch {
      errors.push(`UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY is invalid JSON: ${headers.resolved}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    details: { url, runtime, headers },
  };
}

function getArg(name) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('verify-apk-updates.mjs')) {
  const xmltreeFile = getArg('--xmltree-file');
  const resourcesFile = getArg('--resources-file');
  const expectedRuntimeVersion = getArg('--expected-runtime-version') ?? process.env.RUNTIME_VERSION;
  if (!xmltreeFile || !expectedRuntimeVersion) {
    console.error('Usage: node scripts/verify-apk-updates.mjs --xmltree-file <path> --resources-file <path> --expected-runtime-version <hash>');
    process.exit(1);
  }
  const xmltree = readFileSync(xmltreeFile, 'utf8');
  const resourcesDump = resourcesFile ? readFileSync(resourcesFile, 'utf8') : '';
  const result = verifyApkUpdatesMetadata({ xmltree, resourcesDump, expectedRuntimeVersion });
  console.log('Expo Updates APK metadata:', JSON.stringify(result.details));
  if (!result.ok) {
    for (const err of result.errors) console.error(`::error::${err}`);
    process.exit(1);
  }
  console.log('Verified embedded Expo Updates URL, runtimeVersion, and production channel inside APK.');
}
