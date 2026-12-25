import { chromium } from 'playwright';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

// Operator-provisioned employer sites only. Third-party partners require separate API contracts.
export function approvedPortal(raw: string) {
  const url = new URL(raw);
  const allowed = (process.env.APPROVED_EMPLOYER_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const host = url.hostname;
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !allowed.includes(url.origin) ||
    !host.includes('.') ||
    !/[a-z]$/i.test(host) ||
    /(^|\.)(localhost|local|internal|linkedin\.com|indeed\.[a-z.]+|hiredoor\.in|internshala\.com|naukri\.com|unstop\.com)$/.test(
      host,
    )
  )
    throw Error('Employer origin is not authorized');
  return url;
}
export async function openEmployer(raw: string, manual = false) {
  const url = approvedPortal(raw);
  const dir = join(
    homedir(),
    '.matchverse',
    'sessions',
    createHash('sha256').update(url.origin).digest('hex'),
  );
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(dir, {
    headless: !manual,
    ...(!manual ? { userAgent: 'MatchVerse-Bot/0.1' } : {}),
    chromiumSandbox: true,
    acceptDownloads: false,
    serviceWorkers: 'block',
    args: ['--disable-dev-shm-usage'],
  });
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const target = new URL(req.url());
    if (
      target.origin !== url.origin ||
      (!manual &&
        (['image', 'font', 'media'].includes(req.resourceType()) || !['GET', 'HEAD'].includes(req.method())))
    )
      return route.abort();
    return route.continue();
  });
  return ctx;
}
export async function login(raw: string) {
  const ctx = await openEmployer(raw, true);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto(approvedPortal(raw).href, { waitUntil: 'domcontentloaded' });
    await prompt.question(
      'Sign in manually in Chromium, then press Enter here. Never type credentials in this terminal.',
    );
  } finally {
    prompt.close();
    await ctx.close();
  }
}
