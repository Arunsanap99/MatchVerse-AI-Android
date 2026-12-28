import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkOtaDuplicate,
  parseExistingReleasePayload,
  resolveReleaseMetadata,
} from './release-meta.mjs';

const RV_OLD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const RV_CUR = '4364634885457e41b1922ab7e8a40f55081ff7f7';
const RV_DRAFT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('allocates strictly monotonic versionCode across published releases, drafts, tags, and manual run numbers', () => {
  const meta = resolveReleaseMetadata({
    releases: [
      {
        tag_name: 'v1.0.21',
        draft: false,
        prerelease: false,
        published_at: '2026-12-27T22:59:36Z',
        body: `Older\n\nversionCode: 36\nruntimeVersion: \`${RV_OLD}\``,
      },
      {
        tag_name: 'v1.0.22',
        draft: false,
        prerelease: false,
        published_at: '2026-12-28T05:30:59Z',
        body: `Current\n\nversionCode: 38\nruntimeVersion: \`${RV_CUR}\``,
      },
      {
        tag_name: 'apk-draft-40',
        draft: true,
        prerelease: false,
        created_at: '2026-12-28T09:00:00Z',
        html_url: 'https://github.com/example/releases/tag/apk-draft-40',
        body: `Draft\n\ncommit: abcdef1234567890\nversionCode: 40\nruntimeVersion: \`${RV_DRAFT}\``,
      },
    ],
    tags: ['v1.0.22', 'apk-draft-41'],
    releaseWorkflowRunNumber: 20, // 19 + 20 = 39
    floorCode: 38,
    commitSha: 'abcdef123456ffffffff',
  });

  // Active runtime MUST ignore draft releases!
  assert.equal(meta.activeCode, 38);
  assert.equal(meta.activeTag, 'v1.0.22');
  assert.equal(meta.activeRuntimeVersion, RV_CUR);
  // Monotonic next code must exceed max(38, 40, 41, 39) = 41 -> 42
  assert.equal(meta.maxExistingCode, 41);
  assert.equal(meta.nextVersionCode, 42);
  // Duplicate commit SHA detection catches draft release
  assert.equal(meta.duplicateDraftTag, 'apk-draft-40');
  assert.equal(meta.duplicateDraftCode, 40);
});

test('manual workflow floor is respected when higher than existing releases', () => {
  const meta = resolveReleaseMetadata({
    releases: [],
    tags: [],
    releaseWorkflowRunNumber: 25, // 19 + 25 = 44
    floorCode: 38,
  });
  assert.equal(meta.maxExistingCode, 44);
  assert.equal(meta.nextVersionCode, 45);
});

test('detects duplicate OTA publication for matching sha12 and runtimeVersion', () => {
  const list = {
    currentPage: [
      {
        group: '11111111-2222-3333-4444-555555555555',
        message: 'fix: update banner [sha:abcdef123456]',
        runtimeVersion: RV_CUR,
      },
    ],
  };

  assert.equal(
    checkOtaDuplicate({ listJson: list, sha12: 'abcdef1234569999', runtimeVersion: RV_CUR }).isDuplicate,
    true,
  );
  assert.equal(
    checkOtaDuplicate({ listJson: list, sha12: 'abcdef1234569999', runtimeVersion: RV_DRAFT }).isDuplicate,
    false,
  );
  assert.equal(
    checkOtaDuplicate({ listJson: list, sha12: '999999999999', runtimeVersion: RV_CUR }).isDuplicate,
    false,
  );
  assert.equal(
    checkOtaDuplicate({ listJson: 'not-json', sha12: 'abcdef123456', runtimeVersion: RV_CUR }).checkStatus,
    'parse-error',
  );
});

test('parses existing release metadata payload safely', () => {
  const sha = 'a'.repeat(64);
  const payload = parseExistingReleasePayload({
    tagName: 'v1.0.22',
    body: `Bug fixes\n\nversionCode: 38\nruntimeVersion: \`${RV_CUR}\`\nSHA-256: \`${sha}\``,
    assets: [{ name: 'MatchVerse-arm64.apk', url: 'https://github.com/org/repo/releases/download/v1.0.22/MatchVerse-arm64.apk', size: 123456 }],
  }, 15);
  assert.deepEqual(payload, {
    version: '1.0.22',
    code: 38,
    minimum: 15,
    url: 'https://github.com/org/repo/releases/download/v1.0.22/MatchVerse-arm64.apk',
    sha256: sha,
    notes: 'Bug fixes',
    sizeBytes: 123456,
    runtimeVersion: RV_CUR,
  });
});
