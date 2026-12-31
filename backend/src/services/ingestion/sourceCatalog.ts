export type SourceKind =
  | 'public_api'
  | 'rss'
  | 'ats'
  | 'govt_api'
  | 'aggregator_api'
  | 'career_page';

export type IntegrationStatus =
  | 'implemented_verified'
  | 'implemented_unverified'
  | 'requires_key'
  | 'restricted_or_partner'
  | 'catalogued';

export interface CatalogSource {
  id: string;
  name: string;
  kind: SourceKind;
  group: 'zero_key' | 'ats' | 'govt' | 'credential_api' | 'india_portal' | 'global_board' | 'career_page';
  requiresKey: boolean;
  envKeys?: string[];
  integrationStatus: IntegrationStatus;
  permitsAutomatedFetch: 'yes' | 'conditional' | 'no' | 'verify';
  accessNote: string;
}

/**
 * Deduplicated MatchVerse master source registry derived from MATCHVERSE_RESEARCH_AUDIT.md.
 * - Duplicate IDs consolidated (unstop/dare2compete, foundit, wellfound, ycombinator, builtin, remote_co/remoteco).
 * - Deprecated/shut-down sources (GitHub Jobs, StackOverflow Jobs) excluded.
 * - No source is marked `implemented_verified` until a real live fetch succeeds.
 */
export const MASTER_SOURCE_CATALOG: CatalogSource[] = [
  // --- 3A. Zero-Key Public JSON / RSS APIs (12) ---
  { id: 'remotive', name: 'Remotive', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Attribution + link back required' },
  { id: 'arbeitnow', name: 'Arbeitnow', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Open GET API; keep source link' },
  { id: 'himalayas', name: 'Himalayas', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Optional API key for higher limits' },
  { id: 'jobicy', name: 'Jobicy', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Link back required; rolling window' },
  { id: 'remoteok', name: 'Remote OK', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Attribution + link back required' },
  { id: 'weworkremotely', name: 'We Work Remotely', kind: 'rss', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official RSS feed; attribute WWR' },
  { id: 'workingnomads', name: 'Working Nomads', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public exposed_jobs JSON feed' },
  { id: 'cryptojobslist', name: 'CryptoJobsList', kind: 'rss', group: 'zero_key', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Live probe returned HTTP 403; do not bypass' },
  { id: 'jobtech_sweden', name: 'JobTech Sweden (Platsbanken)', kind: 'govt_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'CC0 open API; live-verified (18 inserted)' },
  { id: 'himalayas_search', name: 'Himalayas Search', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official filtered search endpoint; live-verified (17 inserted)' },
  { id: 'hackernews', name: 'Hacker News Who Is Hiring', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official Algolia HN API (author_whoishiring); live-verified (3 inserted)' },
  { id: 'otta', name: 'Otta (Welcome to the Jungle)', kind: 'public_api', group: 'zero_key', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Check commercial redistribution ToS' },

  // --- 3B. Direct ATS Systems (34) ---
  { id: 'greenhouse', name: 'Greenhouse ATS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Verified live via 19+ employer boards (528 jobs)' },
  { id: 'lever', name: 'Lever ATS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Verified live via 4+ employer boards (581 jobs)' },
  { id: 'ashby', name: 'Ashby ATS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Verified live via 6+ employer boards (110 jobs)' },
  { id: 'workable', name: 'Workable ATS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Verified live via Trexquant (4 India jobs)' },
  { id: 'smartrecruiters', name: 'SmartRecruiters ATS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Verified live via Freshworks (26 India jobs)' },
  { id: 'workday', name: 'Workday CXS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public CXS JSON POST; live-verified via Salesforce (wd12)' },
  { id: 'recruitee', name: 'Recruitee', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public offers JSON; live-verified via bunq (20 inserted)' },
  { id: 'personio', name: 'Personio', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public XML feed; live-verified via personio' },
  { id: 'breezy', name: 'Breezy HR', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public JSON feed; live-verified via breezy' },
  { id: 'pinpoint', name: 'Pinpoint', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public postings.json; live-verified via atombank & lendable' },
  { id: 'jazzhr', name: 'JazzHR', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official JazzHR employer HTML boards and sitemap discovery; live-verified' },
  { id: 'bamboohr', name: 'BambooHR', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Approved employer careers JSON list; live-verified' },
  { id: 'teamtailor', name: 'Teamtailor', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public RSS feed; live-verified via career.teamtailor.com' },
  { id: 'dover', name: 'Dover', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'conditional', accessNote: 'Employer authorization for Dover careers integration required' },
  { id: 'rippling', name: 'Rippling ATS', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public board JSON; live-verified via rippling' },
  { id: 'oracle_cloud', name: 'Oracle Recruiting Cloud', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Keyless Candidate Experience REST JSON; live-verified via Oracle, Honeywell, and Vertiv (6,880+ jobs)' },
  { id: 'successfactors', name: 'SAP SuccessFactors', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public RMK RSS 2.0 /sitemal.xml feed; robots.txt OK; live-verified via Schindler (939) & ZF Group (792)' },
  { id: 'icims', name: 'iCIMS', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Tenant/API key required' },
  { id: 'jobvite', name: 'Jobvite', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'conditional', accessNote: 'Tenant-specific XML/JSON feed' },
  { id: 'zohorecruit', name: 'Zoho Recruit', kind: 'ats', group: 'ats', requiresKey: true, envKeys: ['ZOHO_RECRUIT_TOKEN'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'OAuth or public embed URL' },
  { id: 'comeet', name: 'Comeet', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Employer Careers API UID and token required' },
  { id: 'manatal', name: 'Manatal', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public career page v3 JSON; live-verified via manatal' },
  { id: 'phenom', name: 'Phenom People', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'conditional', accessNote: 'Tenant-specific REST JSON' },
  { id: 'eightfold', name: 'Eightfold AI', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Tenant/OAuth API' },
  { id: 'avature', name: 'Avature', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'conditional', accessNote: 'Configurable schema.org/XML' },
  { id: 'adp_recruiting', name: 'ADP Recruiting', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'no', accessNote: 'Client ID restricted' },
  { id: 'brassring', name: 'IBM BrassRing', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'no', accessNote: 'Partner/Site ID required' },
  { id: 'keka_hire', name: 'Keka Hire', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'API returned HTTP 200 JSON on 6 Indian portals (140 jobs), but robots.txt returns Disallow: / — keep disabled until authorized' },
  { id: 'freshteam', name: 'Freshteam', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Tenant API key' },
  { id: 'darwinbox', name: 'Darwinbox', kind: 'ats', group: 'ats', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Cloudflare-protected candidate API; do not bypass anti-bot protections' },
  { id: 'jobadder', name: 'JobAdder', kind: 'ats', group: 'ats', requiresKey: true, envKeys: ['JOBADDER_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'no', accessNote: 'Recruiter tenant API key' },
  { id: 'recruitcrm', name: 'Recruit CRM', kind: 'ats', group: 'ats', requiresKey: true, envKeys: ['RECRUITCRM_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'no', accessNote: 'Recruiter tenant API key' },
  { id: 'recruiterflow', name: 'Recruiterflow', kind: 'ats', group: 'ats', requiresKey: true, envKeys: ['RECRUITERFLOW_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'no', accessNote: 'Recruiter tenant API key' },
  { id: 'ceipal', name: 'CEIPAL', kind: 'ats', group: 'ats', requiresKey: true, envKeys: ['CEIPAL_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'no', accessNote: 'Recruiter tenant API key' },
  { id: 'jobscore', name: 'JobScore', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public single-request feed.json; robots.txt OK; live-verified via PTP, ImageTrend, Tocaro Blue, Solution Street' },
  { id: 'homerun', name: 'Homerun', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public single-request Atom XML feed (feed.homerun.co); live-verified via Programa, Gradium, Homerun, Thoughtly' },
  { id: 'gupy', name: 'Gupy', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public __NEXT_DATA__ board payload; robots.txt OK; live-verified via Localiza&Co, Creditas, SoftDesign' },
  { id: 'softgarden', name: 'Softgarden', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public Schema.org jobs.feed.json DataFeed + llms.txt; robots.txt OK; live-verified via softgarden' },
  { id: 'join_com', name: 'Join.com', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public candidate-api GraphQL; robots.txt OK; tenants: Vestlane, SECFORCE, SimScale' },
  { id: 'factorial', name: 'Factorial HR', kind: 'ats', group: 'ats', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public sitemap.xml + posting pages; robots.txt OK; live-verified via careers.factorial.com' },

  // --- 3C. Government / Public Employment Services (13, excl. jobtech_sweden dup) ---
  { id: 'usajobs', name: 'USAJOBS', kind: 'govt_api', group: 'govt', requiresKey: true, envKeys: ['USAJOBS_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Free official REST API key + User-Agent' },
  { id: 'arbeitsagentur', name: 'Bundesagentur fuer Arbeit', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Public REST; verify ToS' },
  { id: 'france_travail', name: 'France Travail', kind: 'govt_api', group: 'govt', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Free OAuth registration required' },
  { id: 'eures', name: 'EURES (EU)', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Public EU portal; shard by country' },
  { id: 'jobbank_canada', name: 'Job Bank Canada', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official Job Bank Atom feed with direct job posting links; live-verified' },
  { id: 'ncs_india', name: 'National Career Service (India)', kind: 'govt_api', group: 'govt', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Institutional/partner API only' },
  { id: 'aicte_internships', name: 'AICTE Internship Portal', kind: 'govt_api', group: 'govt', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Institutional access required' },
  { id: 'mycareersfuture', name: 'MyCareersFuture (SG)', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'No open public REST API' },
  { id: 'workforce_australia', name: 'Workforce Australia', kind: 'govt_api', group: 'govt', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Registered provider API only' },
  { id: 'uk_findajob', name: 'UK DWP Find a Job', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'No public JSON API; check terms' },
  { id: 'hellowork', name: 'HelloWork (Japan)', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Japanese locale public portal' },
  { id: 'sarkari_alerts', name: 'Sarkari / FreeJobAlert', kind: 'aggregator_api', group: 'govt', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Unofficial aggregator; link official PSU URL' },
  { id: 'rozgar_samachar', name: 'Rozgar Samachar', kind: 'govt_api', group: 'govt', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Weekly publication; editorial ingest' },

  // --- 3D. Credential-Gated Global APIs (14) ---
  { id: 'adzuna', name: 'Adzuna API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['ADZUNA_APP_ID', 'ADZUNA_APP_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Free eval; commercial license for prod' },
  { id: 'jooble', name: 'Jooble API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['JOOBLE_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: '100 req/day free tier' },
  { id: 'careerjet', name: 'Careerjet Publisher API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['CAREERJET_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Free publisher key; 1,000 req/hr' },
  { id: 'reed', name: 'Reed UK API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['REED_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Free key; ~1,000 req/day' },
  { id: 'findwork', name: 'Findwork API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['FINDWORK_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: '200 jobs/mo free tier' },
  { id: 'themuse', name: 'The Muse API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['THE_MUSE_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Free API key registration' },
  { id: 'jsearch', name: 'JSearch (RapidAPI)', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['RAPIDAPI_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: '200 req/mo free; paid plans available' },
  { id: 'theirstack', name: 'TheirStack', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['THEIRSTACK_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: '350 credits/mo free; paid plans' },
  { id: 'serpapi', name: 'SerpApi Google Jobs', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['SERPAPI_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: '250 searches/mo free; paid plans' },
  { id: 'searchapi', name: 'SearchAPI Google Jobs', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['SEARCHAPI_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Paid per search volume' },
  { id: 'fantasticjobs', name: 'Fantastic.jobs API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['FANTASTIC_JOBS_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Paid direct-ATS feed (approval required)' },
  { id: 'coresignal', name: 'Coresignal Jobs API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, envKeys: ['CORESIGNAL_API_KEY'], integrationStatus: 'requires_key', permitsAutomatedFetch: 'yes', accessNote: 'Paid enterprise API (approval required)' },
  { id: 'brightdata', name: 'Bright Data Jobs API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Paid infrastructure (approval required)' },
  { id: 'oxylabs', name: 'Oxylabs Web Scraper API', kind: 'aggregator_api', group: 'credential_api', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Paid enterprise API (approval required)' },

  // --- 3E. Indian Job Portals (deduplicated) ---
  { id: 'naukri', name: 'Naukri', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Naukri licensed job search feed and reuse rights required' },
  { id: 'internshala', name: 'Internshala', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Internshala job and internship feed agreement required' },
  { id: 'unstop', name: 'Unstop (ex-Dare2Compete)', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Unstop requires explicit permission for automated retrieval and reuse before enabling a connector' },
  { id: 'foundit', name: 'Foundit (ex-Monster India)', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Foundit licensed job feed and reuse rights required' },
  { id: 'instahyre', name: 'Instahyre', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Auth-gated; partner only' },
  { id: 'cutshort', name: 'Cutshort', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Auth/ToS gated; partner only' },
  { id: 'hirist', name: 'Hirist', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Auth/ToS gated; partner only' },
  { id: 'weekday', name: 'Weekday (Independent Search)', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes Weekday directly.' },
  { id: 'shine', name: 'Shine', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API / ToS gated' },
  { id: 'timesjobs', name: 'TimesJobs', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner feed / ToS gated' },
  { id: 'iimjobs', name: 'IIMJobs', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Auth gated; partner only' },
  { id: 'apna', name: 'Apna', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'No public feed; partner only' },
  { id: 'workindia', name: 'WorkIndia', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'No public feed; partner only' },
  { id: 'jobhai', name: 'Job Hai', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'No public feed; partner only' },
  { id: 'herkey', name: 'HerKey (JobsForHer)', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'No public feed; partner only' },
  { id: 'freshersworld', name: 'Freshersworld', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Partner feed preferred' },
  { id: 'freshersnow', name: 'FreshersNow', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Check RSS/ToS before automating' },
  { id: 'geeksforgeeks', name: 'GeeksforGeeks Jobs', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Requires Playwright approval + ToS check' },
  { id: 'prepinsta', name: 'PrepInsta', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Requires Playwright approval + ToS check' },
  { id: 'techgig', name: 'TechGig', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Requires Playwright approval + ToS check' },
  { id: 'codechef', name: 'CodeChef Jobs', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Requires Playwright approval + ToS check' },
  { id: 'codeforces', name: 'Codeforces Jobs', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Requires Playwright approval + ToS check' },
  { id: 'hirect', name: 'Hirect', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'App-centric; verify ToS' },
  { id: 'hiredoor', name: 'HireDoor', kind: 'aggregator_api', group: 'india_portal', requiresKey: true, envKeys: ['HIREDOOR_EMAIL', 'HIREDOOR_PASSWORD'], integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'conditional', accessNote: 'Authenticated HireDoor portal scanner with independent official/ATS/LinkedIn apply-URL resolution and private draft fallback for unresolved jobs.' },
  { id: 'devsunite', name: 'DevsUnite', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Public /jobs/* and <slug>.md allowed by robots.txt and ai.txt with attribution' },
  { id: 'placementindia', name: 'PlacementIndia', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Low tech signal; partner/manual' },
  { id: 'youth4work', name: 'Youth4work', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Low tech signal; partner/manual' },
  { id: 'careersattech', name: 'CareersAt.Tech', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Niche board; verify feed' },
  { id: 'talentd', name: 'Talentd (Independent Search)', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes Talentd directly.' },
  { id: 'freshershunt', name: 'Freshershunt (Independent Search)', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes Freshershunt directly.' },
  { id: 'freshersvoice', name: 'FreshersVoice (Independent Search)', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Uses authorized Tavily/Exa public search for official employer careers/ATS/LinkedIn /jobs/view/ URLs only. Never scrapes FreshersVoice directly.' },

  // --- 3F. Global / Regional Major Boards (deduplicated, deprecated excluded) ---
  { id: 'linkedin', envKeys:['LINKEDIN_EMAIL','LINKEDIN_PASSWORD'], name: 'LinkedIn Jobs', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Requires licensed job search or redistribution API access and an approved connector. Personal LinkedIn login cannot authorize scraping.' },
  { id: 'linkedin_public_search', name: 'LinkedIn Public Index (Tavily/Exa)', kind: 'aggregator_api', group: 'global_board', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Uses authorized Tavily/Exa public search APIs for canonical /jobs/view/ URLs only. Never scrapes LinkedIn or uses login cookies; prefers official employer/ATS apply links.' },
  { id: 'pan_india_discovery', name: 'PAN India Discovery (28 States + 8 UTs)', kind: 'aggregator_api', group: 'india_portal', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Fair round-robin discovery across all 28 Indian states, 8 UTs, Tier-1/2/3 hubs, startups, and categories via authorized Tavily/Exa public search. Auto-registers verified ATS boards in Firestore.' },
  { id: 'indeed', name: 'Indeed', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API / aggregator only' },
  { id: 'glassdoor', name: 'Glassdoor', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Strict anti-bot; aggregator only' },
  { id: 'wellfound', name: 'Wellfound (ex-AngelList)', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Cloudflare/DataDome & login wall' },
  { id: 'ycombinator', name: 'Y Combinator Work at a Startup', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Login gated; use HN Who Is Hiring instead' },
  { id: 'builtin', name: 'Built In', kind: 'aggregator_api', group: 'global_board', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'JS-rendered; Playwright approval + ToS check' },
  { id: 'remote_co', name: 'Remote.co', kind: 'aggregator_api', group: 'global_board', requiresKey: false, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'verify', accessNote: 'Consolidated remote_co/remoteco dup; verify ToS' },
  { id: 'flexjobs', name: 'FlexJobs', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Subscription-gated' },
  { id: 'dice', name: 'Dice', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Partner API only' },
  { id: 'simplyhired', name: 'SimplyHired', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Indeed partner inventory' },
  { id: 'talent_com', name: 'Talent.com', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Publisher API key required' },
  { id: 'ziprecruiter', name: 'ZipRecruiter', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'requires_key', permitsAutomatedFetch: 'conditional', accessNote: 'Publisher API key required' },
  { id: 'jobspresso', name: 'Jobspresso', kind: 'rss', group: 'global_board', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official RSS feed; live-verified (20 inserted)' },
  { id: 'levelsfyi', name: 'Levels.fyi Jobs', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'No public API; partner only' },
  { id: 'seek', name: 'SEEK (AU/NZ)', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API only' },
  { id: 'bayt', name: 'Bayt (MENA)', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API only' },
  { id: 'bdjobs', name: 'BDJobs', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API only' },
  { id: 'stepstone', name: 'StepStone / Xing', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API only' },
  { id: 'totaljobs', name: 'Totaljobs / CWJobs', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner API only' },
  { id: 'nofluffjobs', name: 'NoFluffJobs / JustJoinIT', kind: 'aggregator_api', group: 'global_board', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Verify public API/ToS' },
  { id: 'jobstreet', name: 'JobStreet (SEA)', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'SEEK group partner API' },
  { id: 'japandev', name: 'Wantedly / TokyoDev / Japan Dev', kind: 'aggregator_api', group: 'global_board', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Check RSS/ToS' },
  { id: 'arcdev', name: 'Arc.dev / Turing / Toptal', kind: 'aggregator_api', group: 'global_board', requiresKey: true, integrationStatus: 'restricted_or_partner', permitsAutomatedFetch: 'no', accessNote: 'Partner only' },
  { id: 'nodesk', name: 'NoDesk / DailyRemote / JustRemote', kind: 'rss', group: 'global_board', requiresKey: false, integrationStatus: 'implemented_verified', permitsAutomatedFetch: 'yes', accessNote: 'Official NoDesk RSS feed; live-verified (10 inserted)' },
  { id: 'ai_jobs_net', name: 'AI-Jobs.net / MLJobs / ClimateBase', kind: 'aggregator_api', group: 'global_board', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'verify', accessNote: 'Verify public feeds/ToS' },

  // --- 3G. Direct Company Career Pages (universal JSON-LD / sitemap adapter) ---
  { id: 'company_careers_jsonld', name: 'Direct Company Career Pages (JSON-LD)', kind: 'career_page', group: 'career_page', requiresKey: false, integrationStatus: 'catalogued', permitsAutomatedFetch: 'yes', accessNote: 'robots.txt + sitemap.xml + schema.org JobPosting' },
];
