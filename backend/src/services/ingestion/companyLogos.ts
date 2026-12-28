import { isValidCompanyLogoUrl } from './validator.js';

const NON_EMPLOYER_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'myworkdayjobs.com',
  'oraclecloud.com',
  'zohorecruit.in',
  'zohorecruit.com',
  'rippling.com',
  'jobbank.gc.ca',
  'devsunite.com',
  'cutshort.io',
  'remotive.com',
  'arbeitnow.com',
  'arbeitnow.co.uk',
  'arbeitnow.de',
  'himalayas.app',
  'docs.google.com',
  'forms.gle',
  'linkedin.com',
  'licdn.com',
  'indeed.',
  'naukri.com',
  'internshala.com',
  'unstop.com',
  'wellfound.com',
  'darwinbox',
  'keka.com',
  'bamboohr.com',
  'recruitee.com',
  'taleo',
  'icims.com',
  'jobvite.com',
  'breezy.hr',
  'personio.',
  'pinpointhq.com',
  'jazzhr.com',
  'applytojob.com',
  'teamtailor.com',
  'manatal.com',
  'turbohire.co',
  'dover.com',
  'typeform.com',
  'tally.so',
  'hiredoor.in',
  'jobicy.com',
  'workingnomads.com',
  'weworkremotely.com',
  'remoteok.com',
  'jobspresso.co',
  'nodesk.co',
  'cryptojobslist.com',
  'jobtechdev.se',
  'arbetsformedlingen.se',
  'google.com',
  'microsoft.com',
  'whatsapp.com',
  'bit.ly',
  'tinyurl.com',
  'lnkd.in',
  'freshteam.com',
  'successfactors.',
  'workday.com',
  'paylocity.com',
  'paycomonline.net',
  'ultipro.com',
  'adp.com',
  'ukg.com',
  'dayforcehcm.com',
  'smartapply.indeed.com',
  'jooble.org',
  'glassdoor.',
  'dice.com',
  'ziprecruiter.com',
  'monster.com',
  'foundit.in',
  'shine.com',
  'instahyre.com',
  'hirist.tech',
  'apna.co',
  'hasjob.co',
  'ycombinator.com',
  'workatastartup.com',
  'angel.co',
  'notion.site',
  'notion.so',
  'airtable.com',
  'github.com',
  'gitlab.com',
  'medium.com',
  'substack.com',
  'drive.google.com',
  'forms.office.com',
  't.co',
  'linktr.ee',
  'calendly.com',
  'zoom.us',
  'hire.withgoogle.com',
  'jobs.lever.co',
  'ats.rippling.com',
  'careers.page',
  'kula.ai',
  'ashby.com',
  'gem.com',
  'comeet.com',
  'fountain.com',
  'harri.com',
  'hireology.com',
  'jobscore.com',
  'join.com',
  'homerun.co',
  'factorialhr.com',
  'softgarden.de',
  'gupy.io',
  'traffit.com',
  'vincere.io',
  'bullhorn.com',
  'jobdiva.com',
  'loxo.co',
  'polymer.co',
  'dover.io',
  'careerpuck.com',
  'rippling-ats.com',
  'oracle.com',
  'ibm.com',
  'sap.com',
];

const CAREER_SUBDOMAIN_RE = /^(www|careers?|jobs?|apply|talent|work|join|hr|people|opportunities|recruiting|hire|hiring|portal|empowered|corp|en|global|india)\./i;

export function extractEmployerDomainFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || /(^|\.)(localhost|local|internal)$/i.test(host)) return null;

    // Workday tenant heuristic: salesforce.wd12.myworkdayjobs.com -> salesforce.com
    const wdMatch = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i.exec(host);
    if (wdMatch && wdMatch[1].length >= 3 && !/^(wd|jobs|careers|apply|external)$/.test(wdMatch[1])) {
      return `${wdMatch[1].toLowerCase()}.com`;
    }

    // Zoho Recruit tenant heuristic: ultraviolette.zohorecruit.in -> ultraviolette.com
    const zohoMatch = /^([a-z0-9-]+)\.zohorecruit\.(in|com)$/i.exec(host);
    if (zohoMatch && zohoMatch[1].length >= 3) {
      return `${zohoMatch[1].toLowerCase()}.com`;
    }

    if (
      /(^|\.)arbeitnow\./i.test(host) ||
      NON_EMPLOYER_HOSTS.some((bad) => host === bad || host.endsWith(`.${bad}`) || (bad.endsWith('.') && host.includes(bad)))
    ) {
      return null;
    }

    let cleaned = host;
    while (CAREER_SUBDOMAIN_RE.test(cleaned) && cleaned.split('.').length > 2) {
      cleaned = cleaned.replace(CAREER_SUBDOMAIN_RE, '');
    }
    if (!cleaned.includes('.') || cleaned.split('.').length < 2) return null;
    return cleaned;
  } catch {
    return null;
  }
}

export function buildDomainLogoUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`;
}

export function resolveJobCompanyLogoFallback(
  storedLogoUrl: string | null | undefined,
  applyUrl: string | null | undefined,
): string | null {
  if (isValidCompanyLogoUrl(storedLogoUrl)) return storedLogoUrl.trim();
  const domain = extractEmployerDomainFromUrl(applyUrl);
  if (!domain) return null;
  return buildDomainLogoUrl(domain);
}
