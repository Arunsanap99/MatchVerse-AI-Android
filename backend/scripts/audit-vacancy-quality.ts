import { createClient } from '@supabase/supabase-js';
import { verifier } from '../src/services/ingestion/urlVerifier.js';
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const check = verifier();
const totals = {checked:0, verified:0, unresolved:0, dead:0, unavailable:0, hidden:0, expired:0, draft:0};
let cursor = '';
for (;;) {
  let query = db.from('jobs').select('id,source_id,title,company_name,apply_url,expires_at,status').order('id').limit(500);
  if (cursor) query = query.gt('id',cursor);
  const page = await query;
  if (page.error) throw page.error;
  if (!page.data.length) break;
  cursor = page.data[page.data.length - 1].id;
  await Promise.all(page.data.map(async row => {
    if (row.status === 'hidden' || row.status === 'expired' || row.status === 'draft') {
      totals[row.status as 'hidden'|'expired'|'draft']++;
      return;
    }
    totals.checked++;
    const state = await check(row);
    if (state === 'ok') totals.verified++;
    else if (state === 'error') totals.unavailable++;
    else if (state === 'dead') totals.dead++;
    else totals.unresolved++;
  }));
}
console.log(JSON.stringify(totals));
