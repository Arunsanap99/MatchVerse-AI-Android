import assert from 'node:assert/strict';
import test from 'node:test';

import { createCandidateRouter } from '../src/routes/candidate.routes.js';

test('candidate router registers all user-scoped DELETE routes', () => {
  const router = createCandidateRouter();
  const stack = (router as unknown as {
    stack?: Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
  }).stack ?? [];

  const deletes = stack
    .filter((layer) => layer.route?.methods?.delete)
    .map((layer) => layer.route!.path);

  assert.ok(deletes.includes('/saved-jobs/:jobId'), 'DELETE /saved-jobs/:jobId must exist');
  assert.ok(deletes.includes('/applications/:id'), 'DELETE /applications/:id must exist');
  assert.ok(deletes.includes('/interviews/:id'), 'DELETE /interviews/:id must exist');
  assert.ok(deletes.includes('/notifications/:id'), 'DELETE /notifications/:id must exist');
  assert.ok(deletes.includes('/notifications'), 'DELETE /notifications bulk/all must exist');
});
