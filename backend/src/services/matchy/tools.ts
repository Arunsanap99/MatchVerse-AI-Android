import { z } from 'zod';
import { getSupabaseAdminClient, getSupabasePublicClient, getSupabaseUserClient } from '../../lib/supabase.js';
import { resolveCompanyOverview } from '../companyBrand.js';
import { convertToInr, loadFxRates } from '../fxRates.js';
import { eligible, scoreJobMatch } from '../matching/matchingEngine.js';
import { DEFAULT_SUPPORT_EMAIL } from './knowledgeBase.js';

export interface ToolContext {
  userId: string;
  accessToken?: string;
  appVersionCode?: number;
  supportEmail?: string;
}

export interface ToolCard {
  kind: 'job' | 'company' | 'ticket';
  id?: string | null;
  title: string;
  subtitle: string;
  meta?: string;
  salary?: string;
  score?: number;
  logoUrl?: string | null;
  action?: string;
}

export interface ToolResult {
  tool: string;
  ok: boolean;
  data: Record<string, unknown>;
  cards?: ToolCard[];
  summary: string;
  error?: string;
}

export interface ToolDefinition<TArgs = Record<string, unknown>> {
  name: string;
  description: string;
  permission: 'public_read' | 'user_read' | 'draft_only';
  argsSchema: z.ZodType<TArgs>;
  run: (args: TArgs, ctx: ToolContext) => Promise<ToolResult>;
}

const inrFormatter = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export function formatSalaryForMatchy(
  raw: string | null | undefined,
  rates: Record<string, number> | null,
): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const compact =
    /^(INR|USD|EUR|GBP|CAD|AUD|SGD|AED|CHF|JPY|₹|\$|CA\$|US\$|A\$|€|£)\s*([\d,]+(?:\.\d+)?)(K|M|L|LPA)?(?:\s*[-–—to]+\s*(?:INR|USD|EUR|GBP|CAD|AUD|SGD|AED|CHF|JPY|₹|\$|CA\$|US\$|A\$|€|£)?\s*([\d,]+(?:\.\d+)?)(K|M|L|LPA)?)?(?:\s*(?:\/|per\s+)?\s*(year|yr|annum|month|mo|hour|hr|week|day))?/i.exec(
      trimmed,
    );
  if (!compact) return trimmed;
  const [, rawCur, lowRaw, lowMult, highRaw, highMult, rawUnit] = compact;
  const curMap: Record<string, string> = {
    '₹': 'INR',
    $: 'USD',
    'US$': 'USD',
    'CA$': 'CAD',
    'A$': 'AUD',
    '€': 'EUR',
    '£': 'GBP',
  };
  const currency = curMap[rawCur.toUpperCase()] ?? rawCur.toUpperCase();
  const mult = (m?: string) => {
    if (!m) return 1;
    const u = m.toUpperCase();
    if (u === 'K') return 1_000;
    if (u === 'M') return 1_000_000;
    if (u === 'L' || u === 'LPA') return 100_000;
    return 1;
  };
  const low = Number(lowRaw.replace(/,/g, '')) * mult(lowMult);
  const high = highRaw ? Number(highRaw.replace(/,/g, '')) * mult(highMult || lowMult) : null;
  if (!Number.isFinite(low) || low <= 0) return trimmed;
  const unitMap: Record<string, string> = { yr: 'year', annum: 'year', mo: 'month', hr: 'hour' };
  const unit = rawUnit ? ` / ${unitMap[rawUnit.toLowerCase()] ?? rawUnit.toLowerCase()}` : '';

  if (currency === 'INR') {
    const lowStr = `₹${inrFormatter.format(Math.round(low))}`;
    const highStr = high && high !== low ? ` – ₹${inrFormatter.format(Math.round(high))}` : '';
    return `${lowStr}${highStr}${unit}`;
  }

  if (rates) {
    const inrLow = convertToInr(low, currency, rates);
    const inrHigh = high ? convertToInr(high, currency, rates) : null;
    if (inrLow !== null) {
      const lowStr = `₹${inrFormatter.format(Math.round(inrLow))}`;
      const highStr = inrHigh && Math.round(inrHigh) !== Math.round(inrLow) ? ` – ₹${inrFormatter.format(Math.round(inrHigh))}` : '';
      return `≈ ${lowStr}${highStr}${unit} (${trimmed})`;
    }
  }
  return trimmed;
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

function userDb(ctx: ToolContext) {
  if (ctx.accessToken) return getSupabaseUserClient(ctx.accessToken);
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Database unavailable');
  return admin;
}

function publicDb() {
  return getSupabasePublicClient();
}

const getCatalogStatsTool: ToolDefinition<Record<string, never>> = {
  name: 'get_catalog_stats',
  description: 'Return live published job count, unique company count, active sources, and FX rate date.',
  permission: 'public_read',
  argsSchema: z.object({}).strict(),
  async run() {
    const sb = publicDb();
    const admin = getSupabaseAdminClient() ?? sb;
    const nowIso = new Date().toISOString();
    const [jobsRes, compRes, srcRes, fx] = await Promise.all([
      sb
        .from('jobs')
        .select('id', { count: 'estimated', head: true })
        .eq('status', 'published')
        .or(`expires_at.is.null,expires_at.gt.${nowIso}`),
      sb
        .from('companies')
        .select('id,jobs!inner(id)', { count: 'exact', head: true })
        .eq('jobs.status', 'published'),
      admin.from('job_sources').select('id', { count: 'exact', head: true }).eq('enabled', true),
      loadFxRates().catch(() => null),
    ]);
    const totalJobs = jobsRes.count ?? 0;
    const uniqueCompanies = compRes.count ?? 0;
    const activeSources = srcRes.count ?? 0;
    return {
      tool: 'get_catalog_stats',
      ok: !jobsRes.error,
      data: {
        totalJobs,
        uniqueCompanies,
        activeSources,
        fxDate: fx?.date ?? null,
        fxProvider: fx?.provider ?? null,
      },
      summary: `${totalJobs.toLocaleString('en-IN')} live jobs across ${uniqueCompanies.toLocaleString('en-IN')} unique hiring companies (${activeSources} active sources).`,
    };
  },
};

const searchJobsArgs = z
  .object({
    q: z.string().max(100).optional(),
    company: z.string().max(100).optional(),
    location: z.string().max(80).optional(),
    remote: z.boolean().optional(),
    internship: z.boolean().optional(),
    fresher: z.boolean().optional(),
    hasSalary: z.boolean().optional(),
    limit: z.number().int().min(1).max(8).optional(),
  })
  .strict();

const searchJobsTool: ToolDefinition<z.infer<typeof searchJobsArgs>> = {
  name: 'search_jobs',
  description: 'Search live published jobs with natural filters and formatted INR salaries.',
  permission: 'public_read',
  argsSchema: searchJobsArgs,
  async run(args) {
    const sb = publicDb();
    const nowIso = new Date().toISOString();
    const limit = args.limit ?? 5;
    let query = sb
      .from('jobs')
      .select('id,title,company_id,company_name,location,country,remote,employment_type,experience_level,salary_text,skills,posted_at,apply_url', {
        count: 'estimated',
      })
      .eq('status', 'published')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('posted_at', { ascending: false, nullsFirst: false })
      .limit(limit);

    if (args.remote === true) query = query.eq('remote', true);
    if (args.company?.trim()) query = query.ilike('company_name', `%${escapeLike(args.company.trim())}%`);
    if (args.location?.trim()) query = query.ilike('location', `%${escapeLike(args.location.trim())}%`);
    if (args.hasSalary) query = query.not('salary_text', 'is', null);
    if (args.internship) query = query.or('title.ilike.%intern%,employment_type.ilike.%intern%');
    if (args.fresher) query = query.or('min_years.eq.0,title.ilike.%fresher%,title.ilike.%junior%,title.ilike.%graduate%');
    if (args.q?.trim()) {
      const safe = escapeLike(args.q.trim());
      query = query.or(`title.ilike.%${safe}%,skills.cs.{${args.q.trim().replace(/[,{}]/g, '')}}`);
    }

    const [{ data, count, error }, fx] = await Promise.all([query, loadFxRates().catch(() => null)]);
    if (error) {
      return { tool: 'search_jobs', ok: false, data: {}, summary: 'Job search temporarily unavailable.', error: error.message };
    }
    const rows = data ?? [];
    const uniqueCompanies = [...new Set(rows.map((r) => String(r.company_name)))];
    const cards: ToolCard[] = rows.map((r) => ({
      kind: 'job',
      id: String(r.id),
      title: String(r.title),
      subtitle: `${r.company_name} · ${r.remote ? 'Remote' : r.location || r.country || 'Unspecified'}`,
      salary: formatSalaryForMatchy(r.salary_text as string | null, fx?.rates ?? null) ?? undefined,
      action: `/job/${r.id}`,
    }));
    const total = count ?? rows.length;
    return {
      tool: 'search_jobs',
      ok: true,
      data: {
        total,
        returned: rows.length,
        uniqueCompaniesInSample: uniqueCompanies.length,
        companies: uniqueCompanies,
        jobs: rows.map((r, i) => ({
          index: i + 1,
          id: r.id,
          title: r.title,
          companyName: r.company_name,
          location: r.location,
          remote: r.remote,
          salary: cards[i]?.salary ?? null,
          skills: Array.isArray(r.skills) ? r.skills.slice(0, 6) : [],
        })),
      },
      cards,
      summary: rows.length
        ? `Found ${total.toLocaleString('en-IN')} matching openings (showing top ${rows.length} across ${uniqueCompanies.length} unique companies).`
        : 'No published jobs matched those exact filters.',
    };
  },
};

const getCompanyInfoArgs = z
  .object({
    companyId: z.string().uuid().optional(),
    companyName: z.string().min(1).max(120).optional(),
  })
  .strict();

const getCompanyInfoTool: ToolDefinition<z.infer<typeof getCompanyInfoArgs>> = {
  name: 'get_company_info',
  description: 'Fetch verified Company Overview (logo, domain, industry, HQ, founded year, size, links) and active job count.',
  permission: 'public_read',
  argsSchema: getCompanyInfoArgs,
  async run(args) {
    if (!args.companyId && !args.companyName) {
      return { tool: 'get_company_info', ok: false, data: {}, summary: 'Specify a company name.' };
    }
    const overview = await resolveCompanyOverview({
      companyId: args.companyId ?? null,
      companyName: args.companyName ?? null,
    });
    const sb = publicDb();
    const nowIso = new Date().toISOString();
    let countQuery = sb
      .from('jobs')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'published')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`);
    if (overview.id) countQuery = countQuery.eq('company_id', overview.id);
    else countQuery = countQuery.ilike('company_name', escapeLike(overview.name));
    const { count } = await countQuery;

    return {
      tool: 'get_company_info',
      ok: true,
      data: {
        id: overview.id,
        name: overview.name,
        domain: overview.domain,
        verified: overview.verified,
        industry: overview.industry,
        headquarters: overview.headquarters,
        foundedYear: overview.foundedYear,
        employeeSize: overview.employeeSize,
        companyType: overview.companyType,
        website: overview.website,
        careersUrl: overview.careersUrl,
        linkedinUrl: overview.linkedinUrl,
        description: overview.description,
        activeJobsCount: count ?? 0,
      },
      cards: [
        {
          kind: 'company',
          id: overview.id,
          title: overview.name,
          subtitle: [overview.industry, overview.headquarters].filter(Boolean).join(' · ') || 'Employer profile',
          meta: `${count ?? 0} active jobs`,
          logoUrl: overview.logoUrl,
          action: overview.id ? `/company/${overview.id}` : `/jobs?company=${encodeURIComponent(overview.name)}`,
        },
      ],
      summary: `${overview.name}: ${count ?? 0} active jobs${overview.headquarters ? `, HQ: ${overview.headquarters}` : ''}${overview.industry ? `, ${overview.industry}` : ''}.`,
    };
  },
};

async function loadCandidateContext(ctx: ToolContext) {
  const sb = userDb(ctx);
  const [analysisRes, prefsRes] = await Promise.all([
    sb.from('current_analysis').select('parsed_data').eq('user_id', ctx.userId).maybeSingle(),
    sb
      .from('candidate_preferences')
      .select('target_roles,preferred_locations,remote_only,min_salary')
      .eq('user_id', ctx.userId)
      .maybeSingle(),
  ]);
  const resume = analysisRes.data?.parsed_data;
  if (!resume || resume.validated !== true || resume.analyzed !== true || !Array.isArray(resume.skills) || !resume.skills.length) {
    return null;
  }
  return {
    skills: resume.skills as string[],
    education: (resume.education || []) as string[],
    experienceYears: Number(resume.experienceYears) || 0,
    targetRoles: Array.isArray(prefsRes.data?.target_roles) ? (prefsRes.data.target_roles as string[]) : [],
    preferredLocations: Array.isArray(prefsRes.data?.preferred_locations)
      ? (prefsRes.data.preferred_locations as string[])
      : [],
    remoteOnly: Boolean(prefsRes.data?.remote_only),
    minSalary: typeof prefsRes.data?.min_salary === 'number' ? prefsRes.data.min_salary : null,
  };
}

const getMyMatchesArgs = z
  .object({
    q: z.string().max(100).optional(),
    remote: z.boolean().optional(),
    internship: z.boolean().optional(),
    company: z.string().max(100).optional(),
    limit: z.number().int().min(1).max(8).optional(),
  })
  .strict();

const getMyMatchesTool: ToolDefinition<z.infer<typeof getMyMatchesArgs>> = {
  name: 'get_my_matches',
  description: 'Score live jobs against the authenticated user resume and return top matched jobs and unique companies.',
  permission: 'user_read',
  argsSchema: getMyMatchesArgs,
  async run(args, ctx) {
    const cand = await loadCandidateContext(ctx);
    if (!cand) {
      return {
        tool: 'get_my_matches',
        ok: true,
        data: { needsResume: true, totalMatches: 0, uniqueCompanies: 0 },
        summary: 'No analyzed resume found yet. Upload a readable PDF/DOCX in Upload Resume to unlock personalized matches.',
      };
    }
    const sb = publicDb();
    const nowIso = new Date().toISOString();
    let query = sb
      .from('jobs')
      .select('id,title,company_id,company_name,location,remote,skills,experience_level,min_years,salary_text,employment_type,posted_at')
      .eq('status', 'published')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('posted_at', { ascending: false, nullsFirst: false })
      .limit(250);
    if (args.remote || cand.remoteOnly) query = query.eq('remote', true);
    if (args.company?.trim()) query = query.ilike('company_name', `%${escapeLike(args.company.trim())}%`);
    if (args.internship) query = query.or('title.ilike.%intern%,employment_type.ilike.%intern%');
    if (args.q?.trim()) query = query.ilike('title', `%${escapeLike(args.q.trim())}%`);

    const [{ data, error }, fx] = await Promise.all([query, loadFxRates().catch(() => null)]);
    if (error) {
      return { tool: 'get_my_matches', ok: false, data: {}, summary: 'Unable to compute matches right now.', error: error.message };
    }

    const scored = (data ?? [])
      .filter((j) =>
        eligible(
          cand.experienceYears,
          Boolean(args.remote || cand.remoteOnly),
          Boolean(j.remote),
          '',
          `${j.title} ${j.experience_level || ''}`,
          cand.education,
          Number(j.min_years) || 0,
        ),
      )
      .map((j) => ({
        job: j,
        match: scoreJobMatch(cand, {
          id: String(j.id),
          title: String(j.title),
          companyName: String(j.company_name),
          location: j.location as string | null,
          remote: Boolean(j.remote),
          skills: Array.isArray(j.skills) ? (j.skills as string[]) : [],
          postedAt: j.posted_at as string | null,
          experienceLevel: j.experience_level as string | null,
          descriptionText: null,
        }),
      }))
      .sort((a, b) => b.match.score - a.match.score);

    const limit = args.limit ?? 5;
    const top = scored.slice(0, limit);
    const uniqueCompanies = [...new Set(scored.map((x) => String(x.job.company_name)))];
    const cards: ToolCard[] = top.map((x) => ({
      kind: 'job',
      id: String(x.job.id),
      title: String(x.job.title),
      subtitle: `${x.job.company_name} · ${x.job.remote ? 'Remote' : x.job.location || 'Unspecified'}`,
      salary: formatSalaryForMatchy(x.job.salary_text as string | null, fx?.rates ?? null) ?? undefined,
      score: x.match.score,
      action: `/job/${x.job.id}`,
    }));

    return {
      tool: 'get_my_matches',
      ok: true,
      data: {
        needsResume: false,
        sampledJobs: data?.length ?? 0,
        totalMatches: scored.length,
        uniqueCompanies: uniqueCompanies.length,
        topCompanies: uniqueCompanies.slice(0, 6),
        matches: top.map((x, i) => ({
          index: i + 1,
          id: x.job.id,
          title: x.job.title,
          companyName: x.job.company_name,
          score: x.match.score,
          matchedSkills: x.match.matchedSkills,
          missingSkills: x.match.missingSkills,
          reasons: x.match.reasons,
          improvementTips: x.match.improvementTips,
          salary: cards[i]?.salary ?? null,
        })),
      },
      cards,
      summary: top.length
        ? `${scored.length} eligible matches across ${uniqueCompanies.length} unique companies in the latest ${data?.length ?? 0} live jobs. Top match: ${top[0].job.title} at ${top[0].job.company_name} (${top[0].match.score}%).`
        : 'No eligible matches found for those filters.',
    };
  },
};

const getMyApplicationsTool: ToolDefinition<Record<string, never>> = {
  name: 'get_my_applications',
  description: 'Return the authenticated user tracked applications and status counts.',
  permission: 'user_read',
  argsSchema: z.object({}).strict(),
  async run(_args, ctx) {
    const sb = userDb(ctx);
    const { data, error } = await sb
      .from('job_applications')
      .select('id,job_id,status,updated_at,jobs(id,title,company_name)')
      .eq('user_id', ctx.userId)
      .neq('status', 'saved')
      .order('updated_at', { ascending: false })
      .limit(25);
    if (error) {
      return { tool: 'get_my_applications', ok: false, data: {}, summary: 'Unable to load applications.', error: error.message };
    }
    const rows = data ?? [];
    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[String(r.status)] = (byStatus[String(r.status)] || 0) + 1;
    const cards: ToolCard[] = rows.slice(0, 5).map((r) => {
      const job = Array.isArray(r.jobs) ? r.jobs[0] : r.jobs;
      return {
        kind: 'job',
        id: String(r.job_id),
        title: job?.title || 'Application',
        subtitle: `${job?.company_name || 'Company'} · ${r.status}`,
        action: `/application/${r.id}`,
      };
    });
    return {
      tool: 'get_my_applications',
      ok: true,
      data: { total: rows.length, byStatus, items: rows.slice(0, 5) },
      cards,
      summary: rows.length
        ? `You have ${rows.length} tracked application${rows.length === 1 ? '' : 's'}: ${Object.entries(byStatus)
            .map(([k, v]) => `${v} ${k}`)
            .join(', ')}.`
        : 'You have 0 tracked applications yet.',
    };
  },
};

const getMySavedJobsTool: ToolDefinition<Record<string, never>> = {
  name: 'get_my_saved_jobs',
  description: 'Return the authenticated user saved jobs and unique companies.',
  permission: 'user_read',
  argsSchema: z.object({}).strict(),
  async run(_args, ctx) {
    const sb = userDb(ctx);
    const { data, error } = await sb
      .from('saved_jobs')
      .select('id,job_id,created_at,jobs(id,title,company_name,location,remote,salary_text,status)')
      .eq('user_id', ctx.userId)
      .order('created_at', { ascending: false })
      .limit(25);
    if (error) {
      return { tool: 'get_my_saved_jobs', ok: false, data: {}, summary: 'Unable to load saved jobs.', error: error.message };
    }
    const active = (data ?? []).filter((r) => {
      const j = Array.isArray(r.jobs) ? r.jobs[0] : r.jobs;
      return j && (!j.status || j.status === 'published');
    });
    const companies = [
      ...new Set(
        active
          .map((r) => (Array.isArray(r.jobs) ? r.jobs[0] : r.jobs)?.company_name)
          .filter(Boolean) as string[],
      ),
    ];
    return {
      tool: 'get_my_saved_jobs',
      ok: true,
      data: { total: active.length, uniqueCompanies: companies.length, companies },
      cards: active.slice(0, 5).map((r) => {
        const j = Array.isArray(r.jobs) ? r.jobs[0] : r.jobs;
        return {
          kind: 'job' as const,
          id: String(r.job_id),
          title: j?.title || 'Saved job',
          subtitle: `${j?.company_name || 'Company'} · ${j?.remote ? 'Remote' : j?.location || 'Unspecified'}`,
          action: `/job/${r.job_id}`,
        };
      }),
      summary: active.length
        ? `You have ${active.length} saved job${active.length === 1 ? '' : 's'} across ${companies.length} unique companies.`
        : 'You have 0 saved jobs right now.',
    };
  },
};

const getMySubscriptionTool: ToolDefinition<Record<string, never>> = {
  name: 'get_my_subscription',
  description: 'Return current billing mode, active subscription status, and recent order status (no payment credentials).',
  permission: 'user_read',
  argsSchema: z.object({}).strict(),
  async run(_args, ctx) {
    const liveMode =
      process.env.PAYMENT_MODE === 'live' &&
      process.env.MONETIZATION_ENABLED === 'true' &&
      process.env.RAZORPAY_LIVE_APPROVED === 'true';
    const sb = getSupabaseAdminClient() ?? userDb(ctx);
    const subRes = await sb
      .from('billing_subscriptions')
      .select('status,plan_id,current_period_end,updated_at')
      .eq('user_id', ctx.userId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const status = !subRes.error && subRes.data ? String(subRes.data.status) : 'free';
    return {
      tool: 'get_my_subscription',
      ok: true,
      data: { billingMode: liveMode ? 'live' : 'test', planStatus: status, subscription: subRes.error ? null : subRes.data },
      summary: liveMode
        ? `Current subscription status: ${status} (live billing mode).`
        : `Current plan status: ${status}. Billing is currently in test mode (monetization disabled).`,
    };
  },
};

const checkCouponArgs = z.object({ code: z.string().trim().min(2).max(40) }).strict();
const checkCouponTool: ToolDefinition<z.infer<typeof checkCouponArgs>> = {
  name: 'check_coupon',
  description: 'Check if a coupon code is active or expired without exposing internal admin data.',
  permission: 'public_read',
  argsSchema: checkCouponArgs,
  async run(args) {
    const sb = getSupabaseAdminClient();
    if (!sb) return { tool: 'check_coupon', ok: false, data: {}, summary: 'Coupon check unavailable.' };
    const code = args.code.toUpperCase();
    const r = await sb
      .from('billing_items')
      .select('code,name,active,ends_at,kind')
      .eq('kind', 'coupon')
      .ilike('code', escapeLike(code))
      .limit(1)
      .maybeSingle();
    if (r.error || !r.data) {
      return {
        tool: 'check_coupon',
        ok: true,
        data: { found: false, code },
        summary: `Coupon code "${code}" was not found. Check spelling or open Plans & Offers to see active offers.`,
      };
    }
    const expired = r.data.ends_at && Date.parse(String(r.data.ends_at)) <= Date.now();
    const valid = Boolean(r.data.active) && !expired;
    return {
      tool: 'check_coupon',
      ok: true,
      data: { found: true, code, active: Boolean(r.data.active), expired: Boolean(expired), valid },
      summary: valid
        ? `Coupon "${code}" is active. Verify plan eligibility at checkout.`
        : expired
          ? `Coupon "${code}" has expired.`
          : `Coupon "${code}" is currently inactive.`,
    };
  },
};

const getAppVersionStatusTool: ToolDefinition<Record<string, never>> = {
  name: 'get_app_version_status',
  description: 'Check whether the user installed Android build matches the latest published release.',
  permission: 'public_read',
  argsSchema: z.object({}).strict(),
  async run(_args, ctx) {
    const sb = getSupabaseAdminClient() ?? publicDb();
    const r = await sb
      .from('mv_app_releases')
      .select('version,code,minimum,runtime_version,notes')
      .order('code', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (r.error || !r.data) {
      return {
        tool: 'get_app_version_status',
        ok: true,
        data: { installedCode: ctx.appVersionCode ?? null, latest: null },
        summary: 'Open App Update to check for the latest verified APK or OTA update.',
      };
    }
    const latestCode = Number(r.data.code);
    const installed = ctx.appVersionCode ?? null;
    const upToDate = installed !== null ? installed >= latestCode : null;
    return {
      tool: 'get_app_version_status',
      ok: true,
      data: { installedCode: installed, latestCode, latestVersion: r.data.version, upToDate },
      summary:
        upToDate === true
          ? `You are on the latest version (build ${installed}, v${r.data.version}).`
          : upToDate === false
            ? `Update available: v${r.data.version} (build ${latestCode}). You are on build ${installed}.`
            : `Latest published release is v${r.data.version} (build ${latestCode}). Open App Update to compare with your installed version.`,
    };
  },
};

const getMySupportTicketsTool: ToolDefinition<Record<string, never>> = {
  name: 'get_my_support_tickets',
  description: 'Return the authenticated user support tickets, statuses, and support replies.',
  permission: 'user_read',
  argsSchema: z.object({}).strict(),
  async run(_args, ctx) {
    const sb = userDb(ctx);
    const { data, error } = await sb
      .from('support_tickets')
      .select('id,subject,category,status,created_at,support_replies(id,body,created_at)')
      .eq('user_id', ctx.userId)
      .order('created_at', { ascending: false })
      .limit(10);
    if (error) {
      return { tool: 'get_my_support_tickets', ok: false, data: {}, summary: 'Unable to load support tickets.', error: error.message };
    }
    const rows = data ?? [];
    const cards: ToolCard[] = rows.slice(0, 5).map((t) => ({
      kind: 'ticket',
      id: String(t.id),
      title: String(t.subject),
      subtitle: `${t.category} · ${t.status}`,
      meta: `${Array.isArray(t.support_replies) ? t.support_replies.length : 0} repl${Array.isArray(t.support_replies) && t.support_replies.length === 1 ? 'y' : 'ies'}`,
      action: '/help?ticket=1',
    }));
    return {
      tool: 'get_my_support_tickets',
      ok: true,
      data: { total: rows.length, tickets: rows.slice(0, 5) },
      cards,
      summary: rows.length
        ? `You have ${rows.length} support ticket${rows.length === 1 ? '' : 's'}. Latest: "${rows[0].subject}" (${rows[0].status}).`
        : 'You have no open support tickets.',
    };
  },
};

const getSupportContactTool: ToolDefinition<Record<string, never>> = {
  name: 'get_support_contact',
  description: 'Return verified official MatchVerse support contact email.',
  permission: 'public_read',
  argsSchema: z.object({}).strict(),
  async run(_args, ctx) {
    const sb = publicDb();
    const r = await sb.from('mv_public_config').select('support_email').eq('id', 1).maybeSingle();
    const email =
      (typeof r.data?.support_email === 'string' && /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(r.data.support_email)
        ? r.data.support_email
        : null) ||
      ctx.supportEmail ||
      DEFAULT_SUPPORT_EMAIL;
    return {
      tool: 'get_support_contact',
      ok: true,
      data: { supportEmail: email },
      summary: `Official MatchVerse support email: ${email}. You can also submit a ticket in Help & Support.`,
    };
  },
};

const draftTicketArgs = z
  .object({
    category: z.enum(['support', 'bug', 'feedback', 'fake_job']).default('support'),
    subject: z.string().trim().min(3).max(150),
    description: z.string().trim().min(5).max(1000),
  })
  .strict();

const draftSupportTicketTool: ToolDefinition<z.infer<typeof draftTicketArgs>> = {
  name: 'draft_support_ticket',
  description: 'Prepare a support ticket draft for explicit user confirmation. Never creates a ticket automatically.',
  permission: 'draft_only',
  argsSchema: draftTicketArgs,
  async run(args) {
    return {
      tool: 'draft_support_ticket',
      ok: true,
      data: {
        draft: {
          category: args.category,
          subject: args.subject,
          description: args.description,
          requiresConfirmation: true,
        },
      },
      summary: `Prepared a ${args.category} ticket draft: "${args.subject}". Please confirm to submit.`,
    };
  },
};

export const MATCHY_TOOLS: Record<string, ToolDefinition<any>> = {
  get_catalog_stats: getCatalogStatsTool,
  search_jobs: searchJobsTool,
  get_company_info: getCompanyInfoTool,
  get_my_matches: getMyMatchesTool,
  get_my_applications: getMyApplicationsTool,
  get_my_saved_jobs: getMySavedJobsTool,
  get_my_subscription: getMySubscriptionTool,
  check_coupon: checkCouponTool,
  get_app_version_status: getAppVersionStatusTool,
  get_my_support_tickets: getMySupportTicketsTool,
  get_support_contact: getSupportContactTool,
  draft_support_ticket: draftSupportTicketTool,
};

export const ALL_TOOL_NAMES = Object.keys(MATCHY_TOOLS);

export function listToolMetadata() {
  return Object.values(MATCHY_TOOLS).map((t) => ({
    name: t.name,
    description: t.description,
    permission: t.permission,
  }));
}

export async function executeTool(
  name: string,
  args: unknown,
  ctx: ToolContext,
  enabledTools?: string[],
): Promise<ToolResult> {
  const tool = MATCHY_TOOLS[name];
  if (!tool) {
    return { tool: name, ok: false, data: {}, summary: 'Tool not found.', error: 'unknown_tool' };
  }
  if (enabledTools && !enabledTools.includes(name)) {
    return { tool: name, ok: false, data: {}, summary: 'This capability is currently disabled by admin.', error: 'tool_disabled' };
  }
  const parsed = tool.argsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return { tool: name, ok: false, data: {}, summary: 'Invalid tool parameters.', error: 'invalid_args' };
  }
  try {
    return await tool.run(parsed.data, ctx);
  } catch (err) {
    return {
      tool: name,
      ok: false,
      data: {},
      summary: 'Live data temporarily unavailable.',
      error: err instanceof Error ? err.message : 'tool_error',
    };
  }
}
