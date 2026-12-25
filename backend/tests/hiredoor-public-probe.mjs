import '../dist/config/runtime.js';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import {
  resolveLeadWithEvidence,
  normalizeCompanyName,
  parseRelativePostedAt,
  classifyJobMetadata,
} from '../dist/services/ingestion/leadResolver.js';
import { fetchAtsBoard } from '../dist/services/ingestion/adapters/ats.js';
import { getSupabaseAdminClient } from '../dist/lib/supabase.js';

const browser = await chromium.launch({ headless: true });
let leads = [];
let httpStatus = null;
let captchaOrGate = false;

try {
  const ctx = await browser.newContext({ userAgent: 'MatchVerse-Bot/0.1' });
  const page = await ctx.newPage();
  const res = await page.goto('https://hiredoor.in/latest-jobs', {
    waitUntil: 'domcontentloaded',
    timeout: 25000,
  });
  httpStatus = res?.status() ?? null;
  captchaOrGate = await page.evaluate(() =>
    /captcha|turnstile|recaptcha|hcaptcha|verify you are human/i.test(document.body?.innerText || ''),
  );
  await page
    .waitForFunction(() => document.querySelectorAll('a[href^="/jobs/"]').length > 0, null, {
      timeout: 10000,
    })
    .catch(() => {});

  const raw = await page.evaluate(() => {
    const seen = new Set();
    const out = [];
    for (const a of document.querySelectorAll('a[href^="/jobs/"]')) {
      const href = a.getAttribute('href') || '';
      const slug = href.replace(/^\/jobs\//, '').split(/[?#]/)[0];
      if (!slug || slug.includes('/') || slug.length < 14 || seen.has(href)) continue;
      const lines = Array.from(a.querySelectorAll('*'))
        .filter((el) => !el.childElementCount && (el.textContent || '').trim())
        .map((el) => el.textContent.trim());
      if (lines.length >= 3 && !/sign in|log in|create your account/i.test(lines[2])) {
        seen.add(href);
        out.push({ href, lines: lines.slice(0, 10) });
      }
    }
    return out;
  });

  leads = raw.map((c) => {
    const companyName = c.lines[0];
    const postedRaw = c.lines[1];
    const title = c.lines[2];
    const meta = classifyJobMetadata({ title, location: 'India' });
    return {
      href: c.href,
      companyName,
      normalizedCompany: normalizeCompanyName(companyName),
      title,
      postedRaw,
      postedAt: parseRelativePostedAt(postedRaw),
      ...meta,
    };
  });
} finally {
  await browser.close();
}

// 1. Load MatchVerse's verified official ATS catalog from Supabase
const db = getSupabaseAdminClient();
const { data: verifiedRows } = await db
  .from('jobs')
  .select('company_name,title,location,apply_url,source_id,posted_at')
  .eq('status', 'published')
  .in('source_id', ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee'])
  .limit(3000);

const catalogJobs = (verifiedRows || []).map((r) => ({
  companyName: r.company_name,
  title: r.title,
  location: r.location,
  applyUrl: r.apply_url,
  sourceId: r.source_id,
  postedAt: r.posted_at,
}));

// 2. Also probe public ATS boards derived from each unique HireDoor company name
const uniqueCompanies = [...new Set(leads.map((l) => l.companyName))];
const discoveredBoards = [];
const extraJobs = [];

await Promise.all(
  uniqueCompanies.map(async (comp) => {
    const s1 = comp.toLowerCase().replace(/[^a-z0-9]/g, '');
    const s2 = normalizeCompanyName(comp);
    const slugs = [...new Set([s1, s2].filter((x) => x.length >= 3))];
    for (const atsType of ['greenhouse', 'lever', 'ashby', 'smartrecruiters']) {
      for (const slug of slugs) {
        try {
          const jobs = await fetchAtsBoard({ atsType, identifier: slug, companyName: comp });
          if (jobs.length > 0) {
            discoveredBoards.push({ comp, atsType, slug, count: jobs.length });
            for (const j of jobs) {
              extraJobs.push({
                companyName: j.companyName,
                title: j.title,
                location: j.location,
                applyUrl: j.applyUrl,
                sourceId: atsType,
                postedAt: j.postedAt,
              });
            }
          }
        } catch {
          // Board does not exist or unreachable
        }
      }
    }
  }),
);

const allVerified = [...catalogJobs, ...extraJobs];

// 3. Resolve all discovered leads with evidence & confidence scores
const resolved = leads.map((lead) => {
  const evidence = resolveLeadWithEvidence(lead, allVerified);
  return { ...lead, ...evidence };
});

const matched = resolved.filter((r) => r.matched);
const lowConfidence = resolved.filter((r) => !r.matched && r.reason === 'low_confidence_match');
const unmatched = resolved.filter((r) => !r.matched && r.reason === 'no_matching_ats_board');
const invalid = resolved.filter((r) => !r.matched && r.reason === 'invalid_lead_fields');

const report = {
  checkedAt: new Date().toISOString(),
  httpStatus,
  captchaOrGate,
  discoveredLeads: leads.length,
  uniqueCompanies: uniqueCompanies.length,
  discoveredOfficialBoards: discoveredBoards,
  matchedCount: matched.length,
  lowConfidenceCount: lowConfidence.length,
  unmatchedCount: unmatched.length,
  invalidCount: invalid.length,
  matched,
  lowConfidence,
  leads: resolved,
};

writeFileSync('../artifacts/hiredoor-31-leads-audit.json', JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      checkedAt: report.checkedAt,
      httpStatus,
      captchaOrGate,
      discoveredLeads: report.discoveredLeads,
      uniqueCompanies: report.uniqueCompanies,
      discoveredOfficialBoards: discoveredBoards,
      matchedCount: report.matchedCount,
      lowConfidenceCount: report.lowConfidenceCount,
      unmatchedCount: report.unmatchedCount,
      invalidCount: report.invalidCount,
      matchedSamples: matched.slice(0, 10),
    },
    null,
    2,
  ),
);
