import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeActiveCompanyIds,
  filterActiveCompanies,
} from '../src/services/catalog/activeCompanies.js';

const NOW = Date.parse('2026-12-31T12:00:00.000Z');

test('computeActiveCompanyIds keeps only companies with published, direct, non-expired jobs within 30 days', () => {
  const active = computeActiveCompanyIds(
    [
      // Active: fresh posted_at, published, direct
      { company_id: 'co-fresh', status: 'published', apply_url_kind: 'direct', posted_at: '2026-12-28T00:00:00Z' },
      // Active: missing posted_at, fresh first_discovered_at
      { company_id: 'co-disc', status: 'published', apply_url_kind: null, posted_at: null, first_discovered_at: '2026-12-20T00:00:00Z' },
      // Inactive: older than 30 days
      { company_id: 'co-stale', status: 'published', apply_url_kind: 'direct', posted_at: '2026-11-20T00:00:00Z' },
      // Inactive: expired deadline
      { company_id: 'co-exp', status: 'published', apply_url_kind: 'direct', posted_at: '2026-12-28T00:00:00Z', expires_at: '2026-12-30T00:00:00Z' },
      // Inactive: draft / non-published
      { company_id: 'co-draft', status: 'draft', apply_url_kind: 'direct', posted_at: '2026-12-30T00:00:00Z' },
      // Inactive: listing / unavailable URL
      { company_id: 'co-list', status: 'published', apply_url_kind: 'listing', posted_at: '2026-12-30T00:00:00Z' },
    ],
    NOW,
  );
  assert.deepEqual([...active].sort(), ['co-disc', 'co-fresh']);
});

test('filterActiveCompanies hides inactive companies while reactivating when a fresh job arrives', () => {
  const companies = [
    { id: 'co-1', name: 'Alpha' },
    { id: 'co-2', name: 'Beta' },
  ];
  const before = computeActiveCompanyIds(
    [{ company_id: 'co-1', status: 'published', posted_at: '2026-12-29T00:00:00Z' }],
    NOW,
  );
  assert.deepEqual(
    filterActiveCompanies(companies, before).map((c) => c.id),
    ['co-1'],
  );

  // When a fresh job is discovered for co-2, it automatically reappears without modifying company records
  const after = computeActiveCompanyIds(
    [
      { company_id: 'co-1', status: 'published', posted_at: '2026-12-29T00:00:00Z' },
      { company_id: 'co-2', status: 'published', posted_at: '2026-12-31T08:00:00Z' },
    ],
    NOW,
  );
  assert.deepEqual(
    filterActiveCompanies(companies, after).map((c) => c.id),
    ['co-1', 'co-2'],
  );
});
