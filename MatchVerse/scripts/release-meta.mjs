import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SHA1_RE = /^[a-f0-9]{40}$/i;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const DEFAULT_FLOOR_CODE = 38;
const MANUAL_RELEASE_RUN_OFFSET = 19;

export function extractVersionCodeFromBody(body) {
  const m = String(body || '').match(/versionCode:\s*(\d+)/i);
  return m ? Number(m[1]) : 0;
}

export function extractRuntimeVersionFromBody(body) {
  const m = String(body || '').match(/runtimeVersion:\s*`?([a-f0-9]{40})`?/i);
  return m ? m[1].toLowerCase() : '';
}

export function extractVersionCodeFromTag(tag) {
  const s = String(tag || '').trim();
  const draft = s.match(/^apk-draft-(\d+)$/i);
  if (draft) return Number(draft[1]);
  const vDraft = s.match(/^v?\d+\.\d+\.(\d+)-draft(?:-|$)/i);
  if (vDraft) return Number(vDraft[1]);
  const semver = s.match(/^v?1\.0\.(\d+)$/i);
  if (semver) return Number(semver[1]);
  return 0;
}

export function resolveReleaseMetadata({
  releases = [],
  tags = [],
  releaseWorkflowRunNumber = 0,
  floorCode = DEFAULT_FLOOR_CODE,
  manualAllocatedCode = 0,
  commitSha = '',
}) {
  let maxExistingCode = Math.max(0, Number(floorCode) || 0);
  if (Number(releaseWorkflowRunNumber) > 0) {
    maxExistingCode = Math.max(maxExistingCode, MANUAL_RELEASE_RUN_OFFSET + Number(releaseWorkflowRunNumber));
  }

  let activeCode = 0;
  let activeRuntimeVersion = '';
  let activeTag = '';
  let activeTime = 0;

  const sha12 = String(commitSha || '').trim().toLowerCase().slice(0, 12);
  let duplicateDraftTag = '';
  let duplicateDraftUrl = '';
  let duplicateDraftCode = 0;

  for (const rel of Array.isArray(releases) ? releases : []) {
    const tag = String(rel?.tag_name ?? rel?.tagName ?? '');
    const body = String(rel?.body ?? '');
    const bodyCode = extractVersionCodeFromBody(body);
    const tagCode = extractVersionCodeFromTag(tag);
    const relCode = Math.max(bodyCode, tagCode);
    if (relCode > maxExistingCode) maxExistingCode = relCode;

    if (sha12.length >= 12) {
      const commitMatch = body.match(/commit:\s*`?([a-f0-9]{12,40})`?/i);
      if (commitMatch && commitMatch[1].toLowerCase().startsWith(sha12)) {
        duplicateDraftTag = tag;
        duplicateDraftUrl = String(rel?.html_url ?? rel?.url ?? '');
        duplicateDraftCode = relCode;
      }
    }

    const isDraft = Boolean(rel?.draft);
    const isPrerelease = Boolean(rel?.prerelease);
    if (isDraft || isPrerelease) continue;

    const rv = extractRuntimeVersionFromBody(body);
    if (!SHA1_RE.test(rv)) continue;

    const ts = Date.parse(rel?.published_at || rel?.created_at || '') || 0;
    if (relCode > activeCode || (relCode === activeCode && ts >= activeTime)) {
      activeCode = relCode;
      activeRuntimeVersion = rv;
      activeTag = tag;
      activeTime = ts;
    }
  }

  for (const rawTag of Array.isArray(tags) ? tags : []) {
    const code = extractVersionCodeFromTag(rawTag);
    if (code > maxExistingCode) maxExistingCode = code;
  }

  const nextVersionCode = Math.max(maxExistingCode + 1, Number(manualAllocatedCode) || 0);

  return {
    floorCode: Math.max(0, Number(floorCode) || 0),
    maxExistingCode,
    nextVersionCode,
    activeCode,
    activeTag,
    activeRuntimeVersion,
    duplicateDraftTag,
    duplicateDraftUrl,
    duplicateDraftCode,
  };
}

export function checkOtaDuplicate({ listJson, sha12, runtimeVersion }) {
  const targetSha = String(sha12 || '').trim().toLowerCase().slice(0, 12);
  const targetRv = String(runtimeVersion || '').trim().toLowerCase();
  if (!targetSha || targetSha.length < 7) {
    return { isDuplicate: false, checkStatus: 'skipped', matchedGroupId: '', matchedMessage: '' };
  }

  let parsed = listJson;
  if (typeof listJson === 'string') {
    try {
      parsed = JSON.parse(listJson);
    } catch {
      return { isDuplicate: false, checkStatus: 'parse-error', matchedGroupId: '', matchedMessage: '' };
    }
  }

  const entries = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.currentPage)
      ? parsed.currentPage
      : Array.isArray(parsed?.updates)
        ? parsed.updates
        : null;

  if (!entries) {
    return { isDuplicate: false, checkStatus: 'unknown-shape', matchedGroupId: '', matchedMessage: '' };
  }

  const marker = `[sha:${targetSha}]`;
  for (const entry of entries) {
    const msg = String(entry?.message || '');
    if (!msg.toLowerCase().includes(marker)) continue;
    const entryRv = String(entry?.runtimeVersion || '').trim().toLowerCase();
    if (targetRv && entryRv && entryRv !== targetRv) continue;
    return {
      isDuplicate: true,
      checkStatus: 'checked',
      matchedGroupId: String(entry?.group || entry?.groupId || entry?.id || ''),
      matchedMessage: msg,
    };
  }

  return { isDuplicate: false, checkStatus: 'checked', matchedGroupId: '', matchedMessage: '' };
}

export function parseExistingReleasePayload(releaseObj, minCodeInput = 15) {
  const body = String(releaseObj?.body || '');
  const tagName = String(releaseObj?.tagName || releaseObj?.tag_name || '').trim();
  const codeMatch = body.match(/versionCode:\s*(\d+)/i);
  const shaMatch = body.match(/SHA-256:\s*`?([a-f0-9]{64})`?/i);
  const assets = Array.isArray(releaseObj?.assets) ? releaseObj.assets : [];
  const asset = assets.find((a) => a?.name === 'MatchVerse-arm64.apk');

  if (!tagName || !codeMatch || !shaMatch || !SHA256_RE.test(shaMatch[1]) || !asset?.url) {
    throw new Error('Could not extract tagName, versionCode, SHA-256, or MatchVerse-arm64.apk from release');
  }

  const code = Number(codeMatch[1]);
  const rvMatch = body.match(/runtimeVersion:\s*`?([a-f0-9]{40})`?/i);
  const minInput = Number(minCodeInput || 15);
  const minimum = Math.min(Math.max(1, Number.isFinite(minInput) ? Math.floor(minInput) : 15), code);
  const notes = body.split(/\n\nversionCode:/)[0].trim() || `Release ${tagName}`;
  const version = tagName.replace(/^v/i, '');

  return {
    version,
    code,
    minimum,
    url: asset.url,
    sha256: shaMatch[1].toLowerCase(),
    notes,
    ...(asset.size ? { sizeBytes: Number(asset.size) } : {}),
    ...(rvMatch ? { runtimeVersion: rvMatch[1].toLowerCase() } : {}),
  };
}

function writeGithubOutput(filePath, pairs) {
  const content = Object.entries(pairs)
    .map(([k, v]) => `${k}=${String(v ?? '').replace(/[\r\n]+/g, ' ')}\n`)
    .join('');
  appendFileSync(filePath, content, 'utf8');
}

function parseArgs(argv) {
  const positional = [];
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[key] = argv[++i];
    } else {
      args[key] = 'true';
    }
  }
  return { command: positional[0], args };
}

function main() {
  const { command, args } = parseArgs(process.argv.slice(2));

  if (command === 'resolve-version') {
    const releases = args['releases-file'] ? JSON.parse(readFileSync(args['releases-file'], 'utf8')) : [];
    const tags = args['tags-file']
      ? readFileSync(args['tags-file'], 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];
    const result = resolveReleaseMetadata({
      releases,
      tags,
      releaseWorkflowRunNumber: Number(args['release-wf-run-number'] || 0),
      floorCode: Number(args['floor-code'] || DEFAULT_FLOOR_CODE),
      manualAllocatedCode: Number(args['manual-allocated-code'] || 0),
      commitSha: args.sha || '',
    });
    if (args['github-output']) {
      writeGithubOutput(args['github-output'], {
        max_existing_code: result.maxExistingCode,
        next_version_code: result.nextVersionCode,
        active_code: result.activeCode,
        active_tag: result.activeTag,
        active_runtime_version: result.activeRuntimeVersion,
        duplicate_draft_tag: result.duplicateDraftTag,
        duplicate_draft_url: result.duplicateDraftUrl,
        duplicate_draft_code: result.duplicateDraftCode,
      });
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'check-ota-duplicate') {
    const listText = args['list-file'] ? readFileSync(args['list-file'], 'utf8') : readFileSync(0, 'utf8');
    const result = checkOtaDuplicate({
      listJson: listText,
      sha12: args.sha12 || '',
      runtimeVersion: args['runtime-version'] || '',
    });
    if (args['github-output']) {
      writeGithubOutput(args['github-output'], {
        is_duplicate: String(result.isDuplicate),
        check_status: result.checkStatus,
        matched_group_id: result.matchedGroupId,
      });
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'parse-existing-release') {
    const releaseObj = JSON.parse(readFileSync(args['release-file'], 'utf8'));
    const payload = parseExistingReleasePayload(releaseObj, args['minimum-code'] || 15);
    console.log(JSON.stringify(payload));
    return;
  }

  console.error('Usage: node release-meta.mjs <resolve-version|check-ota-duplicate|parse-existing-release> [options]');
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
