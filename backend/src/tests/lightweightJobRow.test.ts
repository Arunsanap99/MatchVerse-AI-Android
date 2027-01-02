import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildLightweightSupabaseJobPatch,
  buildLightweightSupabaseJobRow,
} from '../services/catalog/lightweightJobRow.js';

test('buildLightweightSupabaseJobRow omits description_text while preserving searchable card metadata and stays compact', () => {
  const hugeDescription = '<p>' + 'Senior Backend Engineer responsibilities. '.repeat(250) + '</p>';
  const row = buildLightweightSupabaseJobRow(
    {
      id: 'job-uuid-1',
      fingerprint: 'fp-1',
      canonical_key: 'ck-1',
      company_id: 'comp-1',
      company_name: 'Acme India',
      title: 'Backend Engineer',
      location: 'Bengaluru, India',
      country: 'IN',
      remote: false,
      apply_url: 'https://careers.acme-india.in/jobs/backend-1',
      apply_url_kind: 'direct',
      source_id: 'greenhouse',
      skills: ['Node.js', 'TypeScript', 'PostgreSQL'],
      posted_at: '2027-01-01T00:00:00.000Z',
      first_discovered_at: '2027-01-02T09:00:00.000Z',
      description_text: hugeDescription,
    },
    '2027-01-02T10:00:00.000Z',
  );
  assert.ok(row);
  assert.equal('description_text' in row, false);
  assert.equal(row.id, 'job-uuid-1');
  assert.equal(row.company_id, 'comp-1');
  assert.equal(row.apply_url, 'https://careers.acme-india.in/jobs/backend-1');
  assert.equal(row.first_discovered_at, '2027-01-02T09:00:00.000Z');
  assert.equal(row.posted_at, '2027-01-01T00:00:00.000Z');
  assert.ok(Buffer.byteLength(JSON.stringify(row), 'utf8') < 1024);
});

test('buildLightweightSupabaseJobPatch omits description_text, first_discovered_at, and posted_at', () => {
  const patch = buildLightweightSupabaseJobPatch(
    {
      apply_url: 'https://careers.acme-india.in/jobs/backend-1',
      apply_url_kind: 'direct',
      skills: ['Node.js'],
      description_text: 'Full HTML description',
      first_discovered_at: '2027-01-02T12:00:00.000Z',
      posted_at: '2027-01-02T11:00:00.000Z',
    },
    '2027-01-02T14:00:00.000Z',
  );
  assert.equal('description_text' in patch, false);
  assert.equal('first_discovered_at' in patch, false);
  assert.equal('posted_at' in patch, false);
  assert.equal(patch.last_seen_at, '2027-01-02T14:00:00.000Z');
});
