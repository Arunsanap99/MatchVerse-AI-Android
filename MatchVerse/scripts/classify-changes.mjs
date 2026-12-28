import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SHA1_RE = /^[a-f0-9]{40}$/i;

const NATIVE_PACKAGE_EXACT = new Set([
  'expo',
  'react-native',
  'nativewind',
  'expo-updates',
  'expo-notifications',
  'expo-secure-store',
  'expo-splash-screen',
  'expo-file-system',
  'expo-document-picker',
  'expo-font',
  'expo-image',
  'expo-linking',
  'expo-web-browser',
  'expo-device',
  'expo-constants',
  'expo-application',
  'expo-auth-session',
  'expo-system-ui',
  'expo-glass-effect',
  'expo-symbols',
  'expo-status-bar',
  'expo-router',
]);

const NATIVE_PACKAGE_PREFIXES = [
  'expo-',
  '@expo/',
  'react-native-',
  '@react-native-',
  '@react-native/',
  '@react-native-community/',
  '@react-native-async-storage/',
  '@firebase/',
  '@react-native-firebase/',
];

const APP_JSON_NATIVE_KEYS = [
  'version',
  'sdkVersion',
  'runtimeVersion',
  'updates',
  'scheme',
  'orientation',
  'icon',
  'splash',
  'userInterfaceStyle',
  'plugins',
  'newArchEnabled',
  'jsEngine',
  'notification',
];

const ANDROID_NATIVE_KEYS = [
  'package',
  'versionCode',
  'permissions',
  'blockedPermissions',
  'intentFilters',
  'adaptiveIcon',
  'icon',
  'splash',
  'googleServicesFile',
  'predictiveBackGestureEnabled',
  'softwareKeyboardLayoutMode',
  'allowBackup',
  'usesCleartextTraffic',
  'edgeToEdgeEnabled',
  'config',
];

const DEFAULT_NATIVE_ASSETS = new Set([
  'MatchVerse/assets/mv-icon.png',
  'MatchVerse/assets/mv-foreground.png',
  'MatchVerse/assets/mv-monochrome.png',
  'MatchVerse/assets/mv-splash.png',
  'MatchVerse/assets/expo.icon',
]);

export function normalizePath(rawPath) {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function stableJson(value) {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

function isLikelyNativePackage(pkgName) {
  if (NATIVE_PACKAGE_EXACT.has(pkgName)) return true;
  return NATIVE_PACKAGE_PREFIXES.some((prefix) => pkgName.startsWith(prefix));
}

export function collectNativeAssetPaths(appJson) {
  const assets = new Set(DEFAULT_NATIVE_ASSETS);
  const expo = appJson?.expo ?? appJson;
  if (!expo || typeof expo !== 'object') return assets;

  const addAsset = (value) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const normalized = normalizePath(value);
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) return;
    assets.add(normalized.startsWith('MatchVerse/') ? normalized : `MatchVerse/${normalized}`);
  };

  addAsset(expo.icon);
  addAsset(expo.splash?.image);
  addAsset(expo.android?.icon);
  addAsset(expo.android?.splash?.image);
  addAsset(expo.android?.adaptiveIcon?.foregroundImage);
  addAsset(expo.android?.adaptiveIcon?.backgroundImage);
  addAsset(expo.android?.adaptiveIcon?.monochromeImage);
  addAsset(expo.notification?.icon);
  addAsset(expo.ios?.icon);

  if (Array.isArray(expo.plugins)) {
    for (const plugin of expo.plugins) {
      if (Array.isArray(plugin) && plugin[1] && typeof plugin[1] === 'object') {
        const opts = plugin[1];
        addAsset(opts.image);
        addAsset(opts.icon);
        addAsset(opts.dark?.image);
      }
    }
  }
  return assets;
}

export function analyzeAppJsonDiff(prevObj, nextObj) {
  const prev = prevObj?.expo ?? prevObj;
  const next = nextObj?.expo ?? nextObj;
  const reasons = [];

  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') {
    return { isNative: true, reasons: ['Unable to parse MatchVerse/app.json diff safely; treating as native change'] };
  }

  for (const key of APP_JSON_NATIVE_KEYS) {
    if (stableJson(prev[key]) !== stableJson(next[key])) {
      reasons.push(`app.json expo.${key} changed`);
    }
  }

  const prevAndroid = prev.android ?? {};
  const nextAndroid = next.android ?? {};
  for (const key of ANDROID_NATIVE_KEYS) {
    if (stableJson(prevAndroid[key]) !== stableJson(nextAndroid[key])) {
      reasons.push(`app.json expo.android.${key} changed`);
    }
  }

  const prevExtraKeys = Object.keys(prevAndroid);
  const nextExtraKeys = Object.keys(nextAndroid);
  const knownAndroid = new Set(ANDROID_NATIVE_KEYS);
  for (const key of new Set([...prevExtraKeys, ...nextExtraKeys])) {
    if (knownAndroid.has(key)) continue;
    if (stableJson(prevAndroid[key]) !== stableJson(nextAndroid[key])) {
      reasons.push(`app.json expo.android.${key} changed`);
    }
  }

  if (stableJson(prev.experiments?.reactCompiler) !== stableJson(next.experiments?.reactCompiler)) {
    reasons.push('app.json expo.experiments.reactCompiler changed');
  }
  if (stableJson(prev.extra?.eas) !== stableJson(next.extra?.eas)) {
    reasons.push('app.json expo.extra.eas changed');
  }

  return { isNative: reasons.length > 0, reasons };
}

export function analyzePackageJsonDiff(prevObj, nextObj) {
  const reasons = [];
  if (!prevObj || !nextObj || typeof prevObj !== 'object' || typeof nextObj !== 'object') {
    return {
      isNative: true,
      needsFingerprintCheck: true,
      reasons: ['Unable to parse MatchVerse/package.json diff safely; treating as native change'],
    };
  }

  const prevDeps = prevObj.dependencies ?? {};
  const nextDeps = nextObj.dependencies ?? {};
  const allDepNames = new Set([...Object.keys(prevDeps), ...Object.keys(nextDeps)]);
  let depsChanged = false;

  for (const name of [...allDepNames].sort()) {
    const before = prevDeps[name];
    const after = nextDeps[name];
    if (before === after) continue;
    depsChanged = true;
    if (isLikelyNativePackage(name)) {
      if (before === undefined) {
        reasons.push(`Native dependency added: ${name}@${after}`);
      } else if (after === undefined) {
        reasons.push(`Native dependency removed: ${name}@${before}`);
      } else {
        reasons.push(`Native dependency updated: ${name} (${before} -> ${after})`);
      }
    }
  }

  return {
    isNative: reasons.length > 0,
    needsFingerprintCheck: depsChanged || stableJson(prevObj.devDependencies) !== stableJson(nextObj.devDependencies),
    reasons,
  };
}

function isMatchVerseScriptOrTest(p) {
  return p.startsWith('MatchVerse/scripts/');
}

function isWorkflowFile(p) {
  return p.startsWith('.github/workflows/') || p.startsWith('.github/actions/');
}

function isNonMobileSkipped(p) {
  if (p.startsWith('backend/')) return 'backend';
  if (p.startsWith('admin/')) return 'admin';
  if (p.startsWith('docs/')) return 'docs';
  if (p.startsWith('releases/') || p.startsWith('artifacts/')) return 'artifacts';
  if (p.startsWith('MatchVerse/supabase/')) return 'supabase';
  if (p.startsWith('MatchVerse/.vscode/')) return 'docs';
  if (
    p === 'render.yaml' ||
    p === 'compose.yaml' ||
    p === 'Caddyfile.example' ||
    p === '.gitignore' ||
    p === '.dockerignore' ||
    p === 'MatchVerse/.gitignore' ||
    p === 'MatchVerse/.env.example' ||
    p === 'MatchVerse/LICENSE'
  ) {
    return 'infra';
  }
  if (/\.md$/i.test(p) || /\.log$/i.test(p) || /\.ps1$/i.test(p)) return 'docs';
  if (/^Screenshot_.*\.png$/i.test(p)) return 'docs';
  if (/^MatchVerse\/check-.*\.cjs$/i.test(p)) return 'docs';
  return null;
}

function isAlwaysNativePath(p, nativeAssets) {
  if (
    p === 'MatchVerse/app.config.js' ||
    p === 'MatchVerse/app.config.ts' ||
    p === 'MatchVerse/fingerprint.config.js' ||
    p === 'MatchVerse/eas.json' ||
    p === '.easignore' ||
    p === 'MatchVerse/.easignore' ||
    /^MatchVerse\/with-[^/]+\.(js|cjs|mjs|ts)$/.test(p) ||
    /^MatchVerse\/google-services.*\.json$/i.test(p) ||
    /^google-services.*\.json$/i.test(p) ||
    p.startsWith('MatchVerse/native/') ||
    p.startsWith('MatchVerse/android/') ||
    p.startsWith('MatchVerse/ios/') ||
    p.startsWith('MatchVerse/plugins/')
  ) {
    return true;
  }
  return nativeAssets.has(p);
}

function isMobileJsPath(p) {
  if (p.startsWith('MatchVerse/src/')) return true;
  if (p.startsWith('MatchVerse/assets/')) return true;
  if (
    /^MatchVerse\/(metro|babel|tailwind|eslint)\.config\.(js|cjs|mjs|ts)$/.test(p) ||
    p === 'MatchVerse/tsconfig.json' ||
    p === 'MatchVerse/nativewind-env.d.ts' ||
    p === 'MatchVerse/expo-env.d.ts'
  ) {
    return true;
  }
  return false;
}

export function classifyChangedFiles(rawFiles, options = {}) {
  const files = [...new Set((rawFiles || []).map(normalizePath).filter(Boolean))].sort();
  const nativeAssets = collectNativeAssetPaths(options.nextAppJson ?? options.prevAppJson);

  const categories = {
    backend: [],
    admin: [],
    docs: [],
    supabase: [],
    infra: [],
    workflows: [],
    scripts: [],
    mobileJs: [],
    mobileNativeCandidates: [],
    other: [],
  };

  const forceNativeReasons = [];
  const reasons = [];

  for (const file of files) {
    if (isWorkflowFile(file)) {
      categories.workflows.push(file);
      continue;
    }
    if (isMatchVerseScriptOrTest(file)) {
      categories.scripts.push(file);
      continue;
    }
    const skippedBucket = isNonMobileSkipped(file);
    if (skippedBucket) {
      categories[skippedBucket].push(file);
      continue;
    }
    if (file === 'MatchVerse/app.json') {
      categories.mobileNativeCandidates.push(file);
      if (options.prevAppJson !== undefined || options.nextAppJson !== undefined) {
        const diff = analyzeAppJsonDiff(options.prevAppJson, options.nextAppJson);
        if (diff.isNative) forceNativeReasons.push(...diff.reasons);
      } else {
        forceNativeReasons.push('MatchVerse/app.json changed (no baseline JSON provided for diff)');
      }
      continue;
    }
    if (file === 'MatchVerse/package.json') {
      categories.mobileNativeCandidates.push(file);
      if (options.prevPackageJson !== undefined || options.nextPackageJson !== undefined) {
        const diff = analyzePackageJsonDiff(options.prevPackageJson, options.nextPackageJson);
        if (diff.isNative) forceNativeReasons.push(...diff.reasons);
      } else {
        forceNativeReasons.push('MatchVerse/package.json changed (no baseline JSON provided for diff)');
      }
      continue;
    }
    if (file === 'MatchVerse/package-lock.json') {
      categories.mobileNativeCandidates.push(file);
      continue;
    }
    if (isAlwaysNativePath(file, nativeAssets)) {
      categories.mobileNativeCandidates.push(file);
      forceNativeReasons.push(`Native configuration/code/asset changed: ${file}`);
      continue;
    }
    if (isMobileJsPath(file)) {
      categories.mobileJs.push(file);
      continue;
    }
    categories.other.push(file);
  }

  const hasMobileJs = categories.mobileJs.length > 0;
  const hasNativeCandidates = categories.mobileNativeCandidates.length > 0;
  const hasMobileChanges = hasMobileJs || hasNativeCandidates;
  const hasScriptChanges = categories.scripts.length > 0 || categories.workflows.length > 0;
  const forceMode = options.forceMode || 'auto';

  let actionHint = 'skip';
  if (forceMode === 'apk-draft') {
    actionHint = 'apk-draft';
    reasons.push('Manual dispatch forced signed draft APK build');
  } else if (forceMode === 'ota-only') {
    actionHint = 'ota-candidate';
    reasons.push('Manual dispatch forced OTA update (fingerprint check still enforced)');
  } else if (forceNativeReasons.length > 0) {
    actionHint = 'apk-draft';
    reasons.push(...forceNativeReasons);
  } else if (hasMobileChanges) {
    actionHint = 'ota-candidate';
    if (hasMobileJs) reasons.push(`Mobile JS/TS/UI/asset files changed (${categories.mobileJs.length})`);
    if (hasNativeCandidates) {
      reasons.push(
        `Mobile dependency/config metadata changed (${categories.mobileNativeCandidates.join(', ')}); runtime fingerprint check will confirm OTA vs APK`,
      );
    }
  } else if (hasScriptChanges) {
    actionHint = 'validate-only';
    reasons.push('Only CI workflows or mobile helper scripts changed; running tests without deploying');
  } else {
    actionHint = 'skip';
    const skippedParts = ['backend', 'admin', 'supabase', 'docs', 'infra']
      .filter((k) => categories[k].length > 0)
      .map((k) => `${k} (${categories[k].length})`);
    if (skippedParts.length > 0) {
      reasons.push(`Non-mobile changes only: ${skippedParts.join(', ')} — skipping OTA/APK`);
    } else if (files.length === 0) {
      reasons.push('No changed files detected — skipping deployment');
    } else {
      reasons.push(`No MatchVerse mobile files changed (${categories.other.join(', ')}) — skipping OTA/APK`);
    }
  }

  return {
    actionHint,
    hasMobileChanges,
    hasScriptChanges,
    forceNativeReasons: [...new Set(forceNativeReasons)],
    reasons: [...new Set(reasons)],
    categories,
    totalFiles: files.length,
  };
}

export function decideFinalDeployment({
  actionHint,
  forceNativeReasons = [],
  computedFingerprint,
  activeRuntimeVersion,
  forceMode = 'auto',
}) {
  const computed = String(computedFingerprint || '').trim().toLowerCase();
  const active = String(activeRuntimeVersion || '').trim().toLowerCase();
  const validComputed = SHA1_RE.test(computed);
  const validActive = SHA1_RE.test(active);

  if (actionHint === 'skip' || actionHint === 'validate-only') {
    return { action: actionHint, reasons: [`No mobile deployment needed (${actionHint})`] };
  }

  if (!validComputed) {
    return { action: 'error', reasons: [`Computed Android fingerprint is missing or invalid: "${computedFingerprint || ''}"`] };
  }

  if (forceMode === 'apk-draft') {
    return { action: 'apk-draft', reasons: ['Manual dispatch requested signed draft APK'] };
  }

  if (forceMode === 'ota-only') {
    if (!validActive) {
      return {
        action: 'error',
        reasons: ['Cannot safely publish OTA: active production runtimeVersion could not be determined'],
      };
    }
    if (computed !== active) {
      return {
        action: 'error',
        reasons: [`OTA blocked: runtime fingerprint mismatch (active=${active}, current=${computed}). Build a new APK instead.`],
      };
    }
    return { action: 'ota', reasons: [`Verified runtime fingerprint match (${computed})`] };
  }

  if (forceNativeReasons.length > 0) {
    return { action: 'apk-draft', reasons: forceNativeReasons };
  }

  if (!validActive) {
    return {
      action: 'error',
      reasons: ['Cannot determine active production runtimeVersion from published releases; refusing unverified OTA publish'],
    };
  }

  if (computed !== active) {
    return {
      action: 'apk-draft',
      reasons: [
        `Android runtimeVersion fingerprint changed (active=${active}, current=${computed}); routing to signed draft APK`,
      ],
    };
  }

  return {
    action: 'ota',
    reasons: [`Android runtimeVersion fingerprint matches active production APK (${computed})`],
  };
}

function readGitJson(ref, repoPath) {
  if (!ref || /^0+$/.test(ref)) return undefined;
  try {
    const out = execFileSync('git', ['show', `${ref}:${repoPath}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

function readWorkingJson(repoPath) {
  if (!existsSync(repoPath)) return null;
  try {
    return JSON.parse(readFileSync(repoPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeGithubOutput(filePath, pairs) {
  const lines = [];
  for (const [key, rawValue] of Object.entries(pairs)) {
    const value = String(rawValue ?? '');
    if (value.includes('\n') || value.includes('\r')) {
      const marker = 'EOF_' + Math.random().toString(36).slice(2, 10).toUpperCase();
      lines.push(`${key}<<${marker}\n${value}\n${marker}\n`);
    } else {
      lines.push(`${key}=${value}\n`);
    }
  }
  appendFileSync(filePath, lines.join(''), 'utf8');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[key] = argv[++i];
    } else {
      args[key] = 'true';
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const subcommand = args.mode === 'decide' ? 'decide' : 'classify';

  if (subcommand === 'decide') {
    const forceNativeReasons = args['force-native-reasons']
      ? JSON.parse(args['force-native-reasons'])
      : [];
    const result = decideFinalDeployment({
      actionHint: args['action-hint'] || 'ota-candidate',
      forceNativeReasons,
      computedFingerprint: args['computed-fingerprint'],
      activeRuntimeVersion: args['active-runtime-version'],
      forceMode: args['force-mode'] || 'auto',
    });
    if (args['github-output']) {
      writeGithubOutput(args['github-output'], {
        action: result.action,
        reasons: result.reasons.join('; '),
      });
    }
    console.log(JSON.stringify(result, null, 2));
    if (result.action === 'error') process.exit(1);
    return;
  }

  let rawFiles = [];
  if (args['files-file'] === '-') {
    rawFiles = readFileSync(0, 'utf8').split(/\r?\n/);
  } else if (args['files-file']) {
    rawFiles = readFileSync(args['files-file'], 'utf8').split(/\r?\n/);
  } else if (args.files) {
    rawFiles = args.files.split(',');
  }

  const normalized = rawFiles.map(normalizePath).filter(Boolean);
  const options = { forceMode: args['force-mode'] || 'auto' };
  const baseRef = args['base-ref'];
  const headRef = args['head-ref'];

  if (normalized.includes('MatchVerse/app.json')) {
    options.prevAppJson = baseRef ? readGitJson(baseRef, 'MatchVerse/app.json') : undefined;
    options.nextAppJson = headRef ? readGitJson(headRef, 'MatchVerse/app.json') : readWorkingJson(path.resolve('MatchVerse/app.json'));
  } else {
    options.nextAppJson = readWorkingJson(path.resolve('MatchVerse/app.json')) ?? undefined;
  }
  if (normalized.includes('MatchVerse/package.json')) {
    options.prevPackageJson = baseRef ? readGitJson(baseRef, 'MatchVerse/package.json') : undefined;
    options.nextPackageJson = headRef
      ? readGitJson(headRef, 'MatchVerse/package.json')
      : readWorkingJson(path.resolve('MatchVerse/package.json'));
  }

  const result = classifyChangedFiles(normalized, options);
  if (args['github-output']) {
    writeGithubOutput(args['github-output'], {
      action_hint: result.actionHint,
      has_mobile_changes: String(result.hasMobileChanges),
      has_script_changes: String(result.hasScriptChanges),
      force_native_reasons: JSON.stringify(result.forceNativeReasons),
      reasons: result.reasons.join('; '),
      total_files: String(result.totalFiles),
      mobile_js_count: String(result.categories.mobileJs.length),
      mobile_native_count: String(result.categories.mobileNativeCandidates.length),
      backend_count: String(result.categories.backend.length),
      admin_count: String(result.categories.admin.length),
      docs_count: String(result.categories.docs.length),
      supabase_count: String(result.categories.supabase.length),
    });
  }
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
