import assert from 'node:assert/strict';
import test from 'node:test';

import { compactJobDescription, evaluateStorageBackpressure } from '../services/catalog/descriptionSanitizer.js';

test('compactJobDescription strips HTML markup and scripts while preserving complete meaningful text', () => {
  const html = `
    <div class="job-body">
      <script>alert("x")</script>
      <style>.a{color:red}</style>
      <h2>Backend Engineer</h2>
      <p>Build APIs with Node.js &amp; TypeScript.</p>
      <ul>
        <li>3+ years experience</li>
        <li>PostgreSQL &amp; Redis</li>
      </ul>
    </div>
  `;
  const out = compactJobDescription(html);
  assert.ok(out);
  assert.equal(out.includes('<script'), false);
  assert.equal(out.includes('<div'), false);
  assert.equal(out.includes('alert("x")'), false);
  assert.ok(out.includes('Backend Engineer'));
  assert.ok(out.includes('Build APIs with Node.js & TypeScript.'));
  assert.ok(out.includes('• 3+ years experience'));
  assert.ok(out.includes('• PostgreSQL & Redis'));
});

test('evaluateStorageBackpressure triggers cleanly at configurable soft limit', () => {
  const ok = evaluateStorageBackpressure({ estimatedJobsCount: 72_572, softLimit: 85_000 });
  assert.equal(ok.backpressure, false);
  assert.equal(ok.softLimit, 85_000);

  const high = evaluateStorageBackpressure({ estimatedJobsCount: 86_000, softLimit: 85_000 });
  assert.equal(high.backpressure, true);
});
