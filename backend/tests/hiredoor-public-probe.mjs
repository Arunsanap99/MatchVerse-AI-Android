import '../dist/config/runtime.js';
import { chromium } from 'playwright';
import {
  resolveOfficialApplyUrlFromAtsJobs,
  parseRelativePostedAt,
  classifyJobMetadata,
} from '../dist/services/ingestion/leadResolver.js';
import { getSupabaseAdminClient } from '../dist/lib/supabase.js';

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ userAgent: 'MatchVerse-Bot/0.1' });
  const page = await ctx.newPage();
  const res = await page.goto('https://hiredoor.in/latest-jobs', {
    waitUntil: 'domcontentloaded',
    timeout: 25000,
  });
  const status = res?.status();
  const finalUrl = page.url();
  const gated = await page.evaluate(() =>
    /captcha|turnstile|recaptcha|hcaptcha|verify you are human/i.test(document.body?.innerText || ''),
  );
  await page
    .waitForFunction(() => document.querySelectorAll('a[href^="/jobs/"]').length > 0, null, {
      timeout: 10000,
    })
    .catch(() => {});

  const cards = await page.evaluate(() => {
    const out = [];
    for (const a of document.querySelectorAll('a[href^="/jobs/"]')) {
      const href = a.getAttribute('href') || '';
      const slug = href.replace(/^\/jobs\//, '').split(/[?#]/)[0];
      if (!slug || slug.includes('/') || slug.length < 14) continue;
      const lines = Array.from(a.querySelectorAll('*'))
        .filter((el) => !el.childElementCount && (el.textContent || '').trim())
        .map((el) => el.textContent.trim());
      if (lines.length >= 3) out.push({ href, lines: lines.slice(0, 8) });
    }
    return out;
  });

  const db = getSupabaseAdminClient();
  const { data: verifiedRows } = await db
    .from('jobs')
    .select('company_name,title,apply_url,source_id')
    .eq('status', 'published')
    .in('source_id', ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee'])
    .limit(2000);
  const mapped = (verifiedRows || []).map((r) => ({
    companyName: r.company_name,
    title: r.title,
    applyUrl: r.apply_url,
    sourceId: r.source_id,
  }));

  const seen = new Set();
  const leads = [];
  let matchedOfficial = 0;
  const matchedSamples = [];
  for (const c of cards) {
    if (seen.has(c.href)) continue;
    seen.add(c.href);
    const companyName = c.lines[0];
    const postedRaw = c.lines[1];
    const title = c.lines[2];
    if (!title || /sign in|log in|create your account/i.test(title)) continue;
    const officialUrl = resolveOfficialApplyUrlFromAtsJobs({ companyName, title }, mapped);
    const meta = classifyJobMetadata({ title, location: 'India' });
    leads.push({
      companyName,
      title,
      postedAt: parseRelativePostedAt(postedRaw),
      ...meta,
      officialUrl: officialUrl || null,
    });
    if (officialUrl) {
      matchedOfficial++;
      if (matchedSamples.length < 5) matchedSamples.push({ companyName, title, officialUrl });
    }
  }
  console.log(
    JSON.stringify(
      {
        httpStatus: status,
        finalUrl,
        captchaOrGate: gated,
        rawCardElements: cards.length,
        uniquePublicLeads: leads.length,
        resolvedToVerifiedOfficialAts: matchedOfficial,
        sampleLeads: leads.slice(0, 5),
        matchedSamples,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
