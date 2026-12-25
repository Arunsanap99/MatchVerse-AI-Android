import { chromium } from 'playwright';
import { createServer } from '../../admin/node_modules/vite/dist/node/index.js';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getSupabaseAdminClient } from '../src/lib/supabase.ts';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import assert from 'node:assert/strict';
if (process.env.APPROVED_TEMPORARY_USERS !== 'yes') throw Error('Temporary account scope required');
const admin = getSupabaseAdminClient();
const api = createApp().listen(0, '127.0.0.1');
let ui,
  browser,
  uid,
  stage = 'startup';
try {
  await new Promise((ok) => api.once('listening', ok));
  process.env.VITE_API_BASE_URL = 'http://127.0.0.1:' + api.address().port;
  process.env.VITE_SUPABASE_URL = env.SUPABASE_URL;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = env.SUPABASE_PUBLISHABLE_KEY;
  ui = await createServer({
    root: resolve('../admin'),
    configFile: false,
    server: { host: '127.0.0.1', port: 5177, open: false },
    logLevel: 'silent',
  });
  await ui.listen();
  const origin = 'http://127.0.0.1:' + ui.httpServer.address().port;
  env.corsOrigins.push(origin);
  browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const p = await browser.newPage();
  stage = 'admin page';
  await p.goto(origin);
  await p.locator('#admin-email').waitFor({ timeout: 15000 });
  const email = 'mv-' + randomUUID() + '@example.com',
    password = randomUUID() + 'Aa1!';
  stage = 'temporary account';
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw Error();
  uid = created.data.user.id;
  stage = 'login';
  await p.fill('#admin-email', email);
  await p.fill('input[type=password]', password);
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/admin/me') && r.request().method() === 'GET', {
      timeout: 16000,
    }),
    p.locator('form button').click(),
  ]);
  console.log('Backend role check', response.status());
  assert.equal(response.status(), 403);
  stage = 'session clearance';
  await p.waitForFunction(() => !Object.keys(localStorage).some((k) => k.endsWith('-auth-token')), null, {
    timeout: 10000,
  });
  await p.locator('.banner-error').waitFor({ timeout: 5000 });
  await p.reload();
  await p.locator('#admin-email').waitFor({ timeout: 10000 });
  assert.equal(await p.locator('table').count(), 0);
  console.log('PASS rejected candidate session removed and protected content absent on reload');
} catch (e) {
  console.log('FAIL', stage, e.name);
  process.exitCode = 1;
} finally {
  if (uid) {
    const cleaned = await admin.auth.admin.deleteUser(uid);
    if (cleaned.error) throw Error('Test account cleanup failed');
    console.log('Temporary account removed');
  }
  await browser?.close();
  await ui?.close();
  api.close();
}
