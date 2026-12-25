import '../src/config/env.ts';
import { getSupabaseAdminClient } from '../src/lib/supabase.ts';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
if (process.env.APPROVED_TEMPORARY_USERS !== 'yes') throw Error('Temporary test account approval required');
const db = getSupabaseAdminClient();
const memory = new Map();
const storage = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => {
    memory.set(k, v);
  },
  removeItem: (k) => {
    memory.delete(k);
  },
};
const make = (persist = false) =>
  createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: persist,
      storage: persist ? storage : undefined,
      autoRefreshToken: false,
      flowType: 'pkce',
    },
  });
const email = 'mv-' + randomUUID() + '@example.com';
const password = randomUUID() + 'aA1!';
let id;
function checked(r) {
  if (r.error) throw Error('Auth status ' + r.error.status + ' code ' + (r.error.code || 'unavailable'));
  return r.data;
}
async function test() {
  const initial = checked(await db.auth.admin.generateLink({ type: 'signup', email, password }));
  id = initial.user.id;
  const client = make();
  const token = initial.properties.email_otp;
  assert.match(token, /^[0-9]{6}$/);
  console.log('Signup token length', token.length);
  const signup = checked(await client.auth.verifyOtp({ type: 'signup', email, token }));
  assert.ok(signup.session && signup.user.id === id);
  console.log('PASS signup OTP verification without delivery');
  checked(await client.auth.signOut());
  const reset = checked(await db.auth.admin.generateLink({ type: 'recovery', email }));
  const code = reset.properties.email_otp;
  assert.match(code, /^[0-9]{6}$/);
  console.log('Recovery token length', code.length);
  const recovery = checked(await client.auth.verifyOtp({ email, token: code, type: 'recovery' }));
  assert.ok(recovery.session && recovery.user.id === id);
  const replacement = randomUUID() + 'aA1!';
  checked(await client.auth.updateUser({ password: replacement }));
  assert.ok((await make().auth.verifyOtp({ email, token: code, type: 'recovery' })).error);
  assert.ok((await make().auth.signInWithPassword({ email, password })).error);
  const persistent = make(true);
  const restored = checked(await persistent.auth.signInWithPassword({ email, password: replacement }));
  assert.ok(restored.session && restored.user.id === id);
  const reopened = make(true);
  const session = checked(await reopened.auth.getSession()).session;
  assert.equal(session?.user.id, id);
  assert.equal(checked(await reopened.auth.getUser()).user.id, id);
  checked(await reopened.auth.signOut({ scope: 'local' }));
  assert.equal(checked(await make(true).auth.getSession()).session, null);
  assert.ok((await make().auth.refreshSession({ refresh_token: session.refresh_token })).error);
  console.log('PASS session restored, local logout and refresh revocation');
  console.log('PASS recovery OTP, replay rejected, password changed, old password rejected');
}
try {
  await test();
} catch (err) {
  console.log('FAIL', err.message.startsWith('Auth status') ? err.message : 'Recovery assertions failed');
  process.exitCode = 1;
} finally {
  if (id) {
    checked(await db.auth.admin.deleteUser(id));
    console.log('Temporary test account removed');
  }
}
