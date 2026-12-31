export type ApplyUrlKind = 'direct' | 'listing' | 'unavailable';

export interface ApplyTarget {
  url: string | null;
  kind: ApplyUrlKind;
  label: 'Apply Now' | 'Email Apply' | 'Contact HR' | 'Unavailable';
  isDirect: boolean;
  host: string | null;
  jobDetailsUrl: string | null;
  companyWebsiteUrl: string | null;
  companyCareersUrl: string | null;
}

const AGGREGATOR_HOSTS = new Set([
  'himalayas.app',
  'www.himalayas.app',
  'arbeitnow.com',
  'www.arbeitnow.com',
  'arbeitnow.co.uk',
  'arbeitnow.de',
  'arbeitnow.nl',
  'www.arbeitnow.nl',
  'arbeitnow.fr',
  'www.arbeitnow.fr',
  'arbeitnow.ch',
  'www.arbeitnow.ch',
  'devsunite.com',
  'www.devsunite.com',
  'jobicy.com',
  'www.jobicy.com',
  'jobbank.gc.ca',
  'www.jobbank.gc.ca',
  'remoteok.com',
  'www.remoteok.com',
  'weworkremotely.com',
  'www.weworkremotely.com',
  'workingnomads.com',
  'www.workingnomads.com',
  'remotive.com',
  'www.remotive.com',
  'jobspresso.co',
  'www.jobspresso.co',
  'nodesk.co',
  'www.nodesk.co',
  'arbetsformedlingen.se',
  'www.arbetsformedlingen.se',
  'cutshort.io',
  'www.cutshort.io',
  'linkedin.com',
  'www.linkedin.com',
  'indeed.com',
  'www.indeed.com',
  'naukri.com',
  'www.naukri.com',
  'internshala.com',
  'unstop.com',
  'wellfound.com',
  'jobgether.com',
  'www.jobgether.com',
  'foundit.in',
  'www.foundit.in',
  'glassdoor.com',
  'www.glassdoor.com',
  'glassdoor.co.in',
  'www.glassdoor.co.in',
]);

const BARE_CAREER_PATH_RE = /^\/(?:en\/?)?(?:careers?|jobs?|openings?|opportunities|positions|join-us|work-with-us)?\/?$/i;
const BLOCKED_HOST_RE = /(^|\.)(localhost|local|internal|example\.com|hiredoor\.in)$/i;

export function safeExternalHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    if (u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || BLOCKED_HOST_RE.test(host)) return null;
    return u.href;
  } catch {
    return null;
  }
}

function isAggregatorHost(host: string): boolean {
  const h = host.toLowerCase();
  return AGGREGATOR_HOSTS.has(h) || /(^|\.)arbeitnow\./i.test(h);
}

// Contact destinations are permitted only when the persisted application kind
// explicitly marks them direct. Never forward arbitrary URI schemes or query parameters.
export function safeVerifiedContactUrl(raw: string | null | undefined, kind?: ApplyUrlKind | null): string | null {
  if (kind !== 'direct' || !raw) return null;
  const value = raw.trim();
  const email = /^mailto:([a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,})$/i.exec(value);
  if (email) {
    const [local, domain] = email[1].toLowerCase().split('@');
    if (!isAggregatorHost(domain) && !BLOCKED_HOST_RE.test(domain) &&
        !/^(?:support|help|billing|sales|info|contact|noreply|no-reply|privacy|legal|admin)$/i.test(local)) {
      return 'mailto:' + email[1];
    }
  }
  if (/^tel:\+?\d{7,15}$/i.test(value)) return 'tel:' + value.slice(4);
  return null;
}

function deriveCareersFallback(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (isAggregatorHost(host)) return null;
    if (host.endsWith('greenhouse.io')) {
      const m = /^\/([^/]+)\/jobs\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}`;
    }
    if (host === 'jobs.lever.co' || host === 'jobs.ashbyhq.com' || host === 'jobs.smartrecruiters.com') {
      const m = /^\/([^/]+)\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}`;
    }
    if (host === 'ats.rippling.com') {
      const m = /^\/([^/]+)\/jobs\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}/jobs`;
    }
    if (host.endsWith('.myworkdayjobs.com')) {
      const m = /^\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/]+)\/job\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}`;
      return u.origin;
    }
    if (host.endsWith('.oraclecloud.com')) {
      const m = /^(\/hcmUI\/CandidateExperience\/en\/sites\/[^/]+)\//i.exec(u.pathname);
      if (m) return `${u.origin}${m[1]}/requisitions`;
    }
    if (/^(careers|jobs)\./i.test(host)) return u.origin;
    return null;
  } catch {
    return null;
  }
}

function upgradeDirectEndpoint(url: string): { applyUrl: string; jobDetailsUrl: string } {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.replace(/\/+$/, '');
    if (host === 'jobs.lever.co' && /^\/[^/]+\/[a-f0-9-]{8,}$/i.test(path)) {
      return { jobDetailsUrl: `${u.origin}${path}`, applyUrl: `${u.origin}${path}/apply` };
    }
    if (host === 'jobs.ashbyhq.com' && /^\/[^/]+\/[a-f0-9-]{8,}$/i.test(path)) {
      return { jobDetailsUrl: `${u.origin}${path}`, applyUrl: `${u.origin}${path}/application` };
    }
    if (host === 'ats.rippling.com' && /^\/[^/]+\/jobs\/[a-f0-9-]{8,}$/i.test(path)) {
      return { jobDetailsUrl: `${u.origin}${path}`, applyUrl: `${u.origin}${path}/apply` };
    }
    return { jobDetailsUrl: url, applyUrl: url };
  } catch {
    return { jobDetailsUrl: url, applyUrl: url };
  }
}

function classifyUrl(url: string): 'direct' | 'listing' | 'unavailable' {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    if (isAggregatorHost(host)) {
      return BARE_CAREER_PATH_RE.test(path) && !u.search ? 'unavailable' : 'listing';
    }
    if (BARE_CAREER_PATH_RE.test(path) && !u.search) return 'unavailable';
    if (
      host.endsWith('greenhouse.io') ||
      host === 'jobs.lever.co' ||
      host === 'jobs.ashbyhq.com' ||
      host === 'apply.workable.com' ||
      host === 'jobs.smartrecruiters.com' ||
      host.endsWith('.myworkdayjobs.com') ||
      host === 'ats.rippling.com' ||
      host.endsWith('.oraclecloud.com') ||
      host.endsWith('.gupy.io') ||
      host.endsWith('.bamboohr.com') ||
      host.endsWith('.breezy.hr') ||
      host.endsWith('.recruitee.com') ||
      host.endsWith('.applytojob.com') ||
      host.endsWith('.pinpointhq.com') ||
      host.endsWith('.personio.de') ||
      host.endsWith('.personio.com') ||
      host.endsWith('.teamtailor.com') ||
      host.endsWith('.homerun.co') ||
      host.endsWith('.career.softgarden.de') ||
      host === 'careers.jobscore.com' ||
      host === 'join.com' ||
      host.endsWith('.careers-page.com') ||
      host === 'www.careers-page.com' ||
      host.endsWith('.turbohire.co') ||
      host.endsWith('.zohorecruit.in') ||
      host.endsWith('.zohorecruit.com') ||
      host === 'docs.google.com' ||
      host === 'forms.gle' ||
      host === 'tally.so' ||
      host === 'typeform.com' ||
      host.endsWith('.typeform.com')
    ) {
      return 'direct';
    }
    if (
      /\/(job|jobs|position|positions|career|careers|apply|opening|openings|requisition|role|vacancy|job_posting)\//i.test(path) &&
      path.split('/').filter(Boolean).length >= 2
    ) {
      return 'direct';
    }
    if (u.searchParams.has('gh_jid') || u.searchParams.has('jobId') || u.searchParams.has('pid')) {
      return 'direct';
    }
    return path.length > 2 ? 'listing' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

function isExactLinkedInJobUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (host !== 'linkedin.com' && host !== 'www.linkedin.com') return false;
    return /^\/jobs\/view\/(?:[a-z0-9-]+-)?(\d{7,15})\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function resolveApplyTarget(job: {
  applyUrl?: string | null;
  jobDetailsUrl?: string | null;
  applyUrlKind?: ApplyUrlKind | null;
  companyWebsiteUrl?: string | null;
  companyCareersUrl?: string | null;
  expiresAt?: string | null;
  company?: { website?: string | null; careers_url?: string | null } | null;
}): ApplyTarget {
  const expired = Boolean(job.expiresAt && !Number.isNaN(Date.parse(job.expiresAt)) && Date.parse(job.expiresAt) <= Date.now());
  const companyWebsiteUrl = safeExternalHttpsUrl(job.companyWebsiteUrl || job.company?.website);
  const rawApply = safeExternalHttpsUrl(job.applyUrl);
  const rawDetails = safeExternalHttpsUrl(job.jobDetailsUrl);
  const companyCareersUrl =
    safeExternalHttpsUrl(job.companyCareersUrl || job.company?.careers_url) ||
    (rawApply ? deriveCareersFallback(rawApply) : null);

  const contact = safeVerifiedContactUrl(job.applyUrl, job.applyUrlKind);
  if (!expired && contact) {
    return {
      url: contact, kind: 'direct', label: contact.startsWith('mailto:') ? 'Email Apply' : 'Contact HR',
      isDirect: true, host: null, jobDetailsUrl: rawDetails, companyWebsiteUrl, companyCareersUrl,
    };
  }

  if (expired || job.applyUrlKind === 'unavailable' || (!rawApply && !rawDetails)) {
    return {
      url: null,
      kind: 'unavailable',
      label: 'Unavailable',
      isDirect: false,
      host: null,
      jobDetailsUrl: rawDetails,
      companyWebsiteUrl,
      companyCareersUrl,
    };
  }

  const chosen = rawApply || rawDetails!;
  const upgraded = upgradeDirectEndpoint(chosen);
  let rawHost: string | null = null;
  try {
    rawHost = new URL(upgraded.applyUrl).hostname.toLowerCase();
  } catch {
    rawHost = null;
  }

  // Never redirect Apply Now to DevsUnite, HireDoor, or other aggregators.
  // Allow exact canonical LinkedIn /jobs/view/<id> fallback only when no official URL is available.
  const exactLinkedIn = isExactLinkedInJobUrl(upgraded.applyUrl);
  if (!rawHost || (isAggregatorHost(rawHost) && !exactLinkedIn)) {
    return {
      url: null,
      kind: 'unavailable',
      label: 'Unavailable',
      isDirect: false,
      host: null,
      jobDetailsUrl: rawDetails || upgraded.jobDetailsUrl,
      companyWebsiteUrl,
      companyCareersUrl,
    };
  }

  const kind: ApplyUrlKind = exactLinkedIn
    ? 'direct'
    : job.applyUrlKind === 'direct' || job.applyUrlKind === 'listing'
      ? job.applyUrlKind
      : classifyUrl(upgraded.applyUrl);

  const host = rawHost.replace(/^www\./, '');

  if (kind !== 'direct') {
    return {
      url: null,
      kind: 'unavailable',
      label: 'Unavailable',
      isDirect: false,
      host: null,
      jobDetailsUrl: rawDetails || upgraded.jobDetailsUrl,
      companyWebsiteUrl,
      companyCareersUrl,
    };
  }

  return {
    url: upgraded.applyUrl,
    kind,
    label: 'Apply Now',
    isDirect: true,
    host,
    jobDetailsUrl: rawDetails || upgraded.jobDetailsUrl,
    companyWebsiteUrl,
    companyCareersUrl,
  };
}
