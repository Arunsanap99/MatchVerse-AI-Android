import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import configure from '../../MatchVerse/app.config.js';
const config = { android: { package: 'ai.matchverse.careers' } };
it('rejects a wrong Firebase client or private server credential before packaging', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mv-fcm-'));
  const file = join(dir, 'client.json');
  const before = process.env.GOOGLE_SERVICES_JSON;
  try {
    process.env.GOOGLE_SERVICES_JSON = file;
    writeFileSync(file, JSON.stringify({ type: 'service_account' }));
    assert.throws(() => configure({ config }), /Never bundle/);
    writeFileSync(
      file,
      JSON.stringify({
        project_info: { project_number: '1', project_id: 'matchverse-ai-da83c' },
        client: [
          {
            client_info: {
              mobilesdk_app_id: 'fixture',
              android_client_info: { package_name: 'test.invalid' },
            },
          },
        ],
      }),
    );
    assert.throws(() => configure({ config }), /Firebase Android client must match/);
  } finally {
    if (before === undefined) delete process.env.GOOGLE_SERVICES_JSON;
    else process.env.GOOGLE_SERVICES_JSON = before;
    unlinkSync(file);
    rmdirSync(dir);
  }
});
