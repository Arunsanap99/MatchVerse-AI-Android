MatchVerse — AI Jobs-Only Android App: Comprehensive Research & Codebase Audit

**Date:** 2026-12-23  
**Scope:** Research and architecture audit only (no code changes, installs, deployments, or secrets exposed).  
**Target Product:** **MatchVerse** — AI Jobs-Only Android app sharing the existing SkillVerse AI backend and Firebase foundation.

---

## 1. Executive Summary

SkillVerse AI already contains a **production-shaped recruitment and AI job-matching backend** — far beyond early planning docs. Rather than rebuilding ingestion, resume parsing, or matching from scratch, **MatchVerse Android should connect directly to the existing `/api/v1/recruitment/*`, `/api/v1/job-matching/*`, and `/api/v1/resume/*` APIs** while closing a short list of auth, deduplication, mobile-push, and Firestore-sync gaps.

### Key Verified Totals
| Metric | Verified Count | Source |
|---|---:|---|
| Existing `UNIVERSAL_SOURCE_REGISTRY` rows | **117** | `server/src/services/recruitment/sources/sourceRegistry.js` |
| Unique IDs in existing registry | **112** | 5 duplicate IDs (`unstop`, `foundit`, `wellfound`, `ycombinator`, `builtin`) + 1 near-duplicate (`remote_co` / `remoteco`) = **111 distinct** |
| Implemented ATS adapters (callable code) | **15** | `server/src/services/recruitment/ats/index.js` |
| URL-detectable ATS patterns | **22** | `detectAtsFromUrl()` in `ats/index.js` |
| **Total deduplicated verified platforms in this report** | **138** | Sections 3A–3G below (plus unlimited direct company career sites via JSON-LD/ATS) |
| Seeded companies in local snapshot | **392** | `server/src/data/recruitment_snapshot.json` |
| Seeded jobs in local snapshot | **10,047** | `server/src/data/recruitment_snapshot.json` |
| Seeded `job_intelligence` records | **16,402** | `server/src/data/job_matching_snapshot.json` (6,355 more than `jobs` — stale/orphaned records to prune) |
| Seeded candidate profiles / preferences | **77 / 70** | `server/src/data/job_matching_snapshot.json` |
| Seeded applications / feedback / notifications | **74 / 27 / 354** | `server/src/data/job_matching_snapshot.json` |

---

## 2. SkillVerse AI Existing Codebase Audit

### 2.1 Recruitment & Job Scraping Subsystem
**Routes:** `server/src/routes/recruitment.routes.js` mounted at `/api/v1/recruitment`.
- **Public/Student:** `GET /overview`, `/suggestions`, `/jobs`, `/jobs/:jobId`, `/companies`, `/companies/:companyId`, `/companies/:companyId/research`.
- **Authenticated Student:** `GET/POST/DELETE /saved`, `/saved/:jobId`, `/saved-searches`, `/saved-searches/:searchId`, `POST /companies/:companyId/research`.
- **Admin (`authenticate` + `authorize(['admin'])`):** Full CRUD for sources, companies, jobs, users, pricing/coupons, scraper settings, scan control (`start`, `progress`, `pause`, `resume`, `cancel`), retry errors, company discovery, auto-find logos, bulk parse, analytics, export.
  - **Good news:** Unlike older audit notes in `AGENTS.md`, `recruitment.routes.js` **already enforces** `authenticate` and `authorize(['admin'])` on all admin endpoints.

**Core Services (`server/src/services/recruitment/`):**
- `scanner.service.js`: Concurrent adaptive worker queue (`runAdaptiveWorkers`), rate-limit throttling, pause/resume/cancel, scan history & queue persistence.
- `ats/index.js`: **15 implemented adapters** (`greenhouse`, `lever`, `ashby`, `workable`, `smartrecruiters`, `workday`, `recruitee`, `personio`, `breezy`, `pinpoint`, `jazzhr`, `bamboohr`, `dover`, `rippling`, `teamtailor`) + URL detection for 7 more (`oracle_cloud`, `successfactors`, `icims`, `jobvite`, `zohorecruit`, `comeet`, `manatal`).
- `sources/globalSources.service.js`: Coordinates discovery sources (`remotive`, `arbeitnow`, `remoteok`, `himalayas`, `himalayas_search`, `jobicy`, `themuse`, `weworkremotely`, `workingnomads`, `hackernews`, `otta`, `ycombinator`, plus Playwright/Chromium modules for `hiredoor`, `linkedin`, `internshala`, `wellfound`, `remote_co`, `builtin`, `unstop`, `foundit`, `dare2compete`, `geeksforgeeks`, `prepinsta`, `techgig`, `codechef`, `codeforces`, `hirect`, and `careerPageScraper.service.js`).
- `jobValidator.service.js`: Multi-layer anti-noise filter rejecting nav links, culture headings, non-job URLs, bare career pages, fabricated placeholders, and registration-fee scams.
- `directApplyResolver.service.js`: Resolves direct employer apply URLs.
- `recruitmentDb.service.js`: Firestore + in-memory mirror + local JSON snapshot fallback (`recruitment_snapshot.json`), with fingerprint deduplication (`makeJobFingerprint`, `makeJobId`) and expiry checks (`deadline.js`).

**Issues Found in Recruitment Audit:**
1. **Duplicate Registry IDs:** `sourceRegistry.js` defines `unstop`, `foundit`, `wellfound`, `ycombinator`, `builtin` twice (once under Chromium, once under `manual_or_partner`), plus `remote_co` and `remoteco`.
2. **Registered-Only Credential APIs:** `adzuna`, `jooble`, `jsearch`, `theirstack`, `serpapi`, `searchapi`, `careerjet`, `reed`, `fantasticjobs`, `coresignal`, `findwork`, `usajobs` exist in `UNIVERSAL_SOURCE_REGISTRY` but are **filtered out** of `GLOBAL_PLATFORM_REGISTRY` in `globalSources.service.js` (`s.category === 'ATS Provider' || isDiscoverySource(s.id) || s.id === 'company_careers_chromium'`). They need adapter wiring to activate.
3. **Orphaned Intelligence Records:** `job_matching_snapshot.json` has `16,402` `job_intelligence` entries vs `10,047` `jobs` — add TTL/orphan cleanup.
4. **Heavy Chromium Dependency on Node Server:** `playwright` runs in-process inside the Express server (`browserManager.service.js`). For Render/small VMs powering an Android app, browser scraping should be isolated in a scheduled worker or replaced with official APIs/ATS feeds.

### 2.2 AI Job Matching & Resume Parsing Subsystem
**Routes:** `server/src/routes/jobMatching.routes.js` mounted at `/api/v1/job-matching`.
- **Auth & Rate Limiting:** All routes enforce `router.use(authenticate, jmLimiter)` (80 req/min keyed by `req.user?.uid || req.ip`). Admin routes add `authorize(['admin'])`.
- **Endpoints:** `POST /resume/parse`, `POST /resume/import-skillverse`, `GET/PUT/DELETE /profile`, `PUT /preferences`, `GET /recommendations`, `POST/DELETE /feedback`, `GET/PUT /applications`, `POST /applications/:jobId/follow-up-draft`, `POST /cover-letter`, `POST /interview-prep`, `POST /interview-prep/evaluate`, `GET /notifications`, `PATCH /notifications/:notifId/read`, `GET /analytics`, Gmail OAuth routes (`/gmail/*`), and admin (`/admin/analytics`, `/admin/config`, `/admin/reprocess`).

**Core Services (`server/src/services/jobMatching/`):**
- `resumeIntelligence.service.js`: PDF (`pdf-parse` + CMap fallback), DOCX (`zlib` XML inflate; `mammoth` also installed in `server/package.json`), TXT, PNG/JPEG (Gemini multimodal OCR fallback), prompt-injection sanitization, non-resume/certificate rejection.
- `skillTaxonomy.service.js`: Canonical skill normalization, synonym map, transferable-skill graph, role similarity, hybrid vector embeddings (Gemini + deterministic fallback).
- `matchingEngine.service.js`: 7-gate eligibility evaluation (`experience`, `skills`, `workAuthorization`, `language`, `graduationYear`, `certifications`, `location`), fresher protection (never recommends 3+ yr mandatory roles to 0-yr freshers), skill-gap roadmaps, in-memory match cache, explainable match bands (`Excellent` → `Minimal`).
- `jobIntelligence.service.js`: Enriches job records with structured skills/requirements.
- `applicationTracker.service.js`, `careerAnalytics.service.js`, `interviewPrep.service.js`.
- `gmailIntelligence.service.js`: AES-256-GCM encrypted OAuth tokens for syncing application emails (uses `GMAIL_TOKEN_ENCRYPTION_KEY`, falling back to a hardcoded dev string if unset — **must fail closed in production**).
- **Resume AI route:** `server/src/routes/resume.routes.js` (`POST /api/v1/resume/ai-assist`, authenticated + rate limited).

### 2.3 Firebase & Security Rules Audit (`firestore.rules`)
- **Properly secured owner-scoped collections:** `users/{uid}`, `users/{uid}/resumes`, `candidate_profiles/{uid}`, `candidate_preferences/{uid}`, `saved_jobs`, `job_matches`, `saved_searches`, `job_applications`, `matching_feedback`, `job_notifications`.
- **Properly admin-gated public/ops collections:** `companies` (public read), `jobs` (public read if `status == 'published'`), `job_sources`, `company_sources`, `scan_history`, `scan_queue`, `scan_errors`, `job_versions`, `recruitment_settings`, `matching_config`, `matching_analytics`.
- **Gaps to address for MatchVerse:**
  1. `gmail_oauth_tokens` and `gmail_sync_logs` (referenced in `gmailIntelligence.service.js`) have **no explicit rule** in `firestore.rules` (default-deny blocks client access, which is good for tokens, but should be explicitly documented `allow read, write: if false;` for clarity).
  2. `recruitment_coupons` (in `recruitmentDb.service.js`) has no explicit rule (default-deny; add admin-only rule if exposed).
  3. **No FCM device token collection** (`user_devices` / `fcm_tokens`) exists yet for Android push notifications.
  4. **Local JSON snapshot fallbacks** (`recruitment_snapshot.json`, `job_matching_snapshot.json`) are process-local — fine for dev, unsuitable as primary storage across horizontal instances or Render ephemeral disks.

### 2.4 Existing Environment Variable Names (`server/src/config/env.js` — NO values read)
Already defined: `NODE_ENV`, `PORT`, `CLIENT_ORIGIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `CLOUDINARY_*`, `AI_PROVIDER`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `GMAIL_TOKEN_ENCRYPTION_KEY`, `EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`, `JINA_API_KEY`.  
**Not yet declared in `env.js` Zod schema** (read directly via `process.env` or unconfigured): `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_API_KEY`, `JSEARCH_API_KEY`, `RAPIDAPI_KEY`, `THEIRSTACK_API_KEY`, `SERPAPI_API_KEY`, `SEARCHAPI_API_KEY`, `CAREERJET_API_KEY`, `REED_API_KEY`, `FINDWORK_API_KEY`, `USAJOBS_API_KEY`, `THE_MUSE_API_KEY`, `HIMALAYAS_API_KEY`, `JOBICY_API_KEY`, `FANTASTIC_JOBS_API_KEY`, `CORESIGNAL_API_KEY`, `ZOHO_RECRUIT_TOKEN`, `JOBADDER_API_KEY`, `RECRUITCRM_API_KEY`, `RECRUITERFLOW_API_KEY`, `CEIPAL_API_KEY`, `TEAMTAILOR_API_KEY`, `GREENHOUSE_API_KEY`, `LEVER_API_KEY`, `ASHBY_API_KEY`, `WORKABLE_API_KEY`, `SMARTRECRUITERS_API_KEY`.

---

## 3. Comprehensive Worldwide Job Platform Catalog (138 Verified Deduplicated Sources)

> **Legend — SkillVerse Status:** `LIVE` = implemented adapter/source | `REG-ONLY` = in `sourceRegistry.js` but not wired | `DUP` = duplicate entry exists in `sourceRegistry.js` | `NEW` = newly researched addition.  
> **Freshness:** Estimated typical lag from employer publish to feed availability.  
> **Direct Apply:** `Yes` = direct employer/ATS link | `Partial` = mix of direct & portal | `Redirect` = portal apply page.

### 3A. Zero-Key Public JSON / RSS APIs — Priority Tier 1 (12 Sources)
Free, legally accessible, structured, no credentials required.

| # | Platform | Region / Focus | Official Endpoint / Feed | Auth / Key | Free / Paid Limits | Restrictions / ToS | Freshness | Direct Apply | SkillVerse Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Remotive** | Global Remote Tech | `https://remotive.com/api/remote-jobs` | None | Free; polite rate (~15 rpm) | Attribution + link back required | Hours | Yes | `LIVE` |
| 2 | **Remote OK** | Global Remote Tech | `https://remoteok.com/api` / `.rss` | None | Free; polite rate (~15 rpm) | Attribution + link back to Remote OK | Real-time–Hours | Yes | `LIVE` |
| 3 | **Arbeitnow** | EU / UK / Remote | `https://www.arbeitnow.com/api/job-board-api` | None | Free; open GET (~20 rpm) | Sourced from ATS; keep source link | Hours | Yes | `LIVE` |
| 4 | **Himalayas** | Global Remote | `https://himalayas.app/jobs/api` | None (optional key) | Free; higher limits w/ key | Keep direct apply link / attribution | Hours | Yes | `LIVE` |
| 5 | **Himalayas Search** | Global Remote | `https://himalayas.app/jobs/api/search` | None (optional key) | Free; search-filtered | Same as Himalayas | Hours | Yes | `LIVE` |
| 6 | **Jobicy** | Global Remote | `https://jobicy.com/api/jobs` (+ `/status`) | None (optional key) | Free; rolling 7-day window | Link back; supports `geo`, `industry`, `tag` | Real-time–7d | Yes | `LIVE` |
| 7 | **We Work Remotely** | Global Remote | `https://weworkremotely.com/remote-jobs.rss` + category RSS | None | Free RSS (~10 rpm) | Official RSS; attribute WWR | Hours | Partial | `LIVE` |
| 8 | **Working Nomads** | Global Remote | Public JSON feed (`/api/exposed_jobs/`) | None | Free; polite polling | Verify endpoint availability per cycle | Hours–1d | Partial | `LIVE` |
| 9 | **Hacker News Who Is Hiring** | Global Startups | Firebase HN API (`hacker-news.firebaseio.com/v0/`) + `hnrss.org/jobs` | None | Free; high limits | Unstructured comments; parse monthly thread | Monthly (1st) + live | Yes | `LIVE` |
| 10 | **Otta (Welcome to the Jungle)** | Global / UK / US Tech | Public board search endpoints | None | Free; rate-limited | Check ToS for commercial redistribution | Hours–1d | Yes | `LIVE` |
| 11 | **CryptoJobsList** | Global Web3 / Remote | `https://cryptojobslist.com/jobs.rss?jobLocation=Remote` | None | Free RSS | Attribution required | Hours | Yes | `NEW` |
| 12 | **JobTech Sweden (Platsbanken)** | Sweden / EU | JobSearch / JobStream OpenAPI (`jobtechdev.se`) | None | Free, **CC0 public domain** | Open digital commons; best-in-class API | Real-time | Yes | `NEW` |

---

### 3B. ATS Systems — Direct Employer Career Feeds — Priority Tier 1/2 (30 Sources)
Direct-from-employer postings with highest freshness and direct apply links. Zero anti-bot risk on public board endpoints; requires knowing company slug/board token.

| # | ATS Platform | Public Endpoint / Feed Format | Auth / Key | Rate / Limits | Freshness | Direct Apply | SkillVerse Status |
|---|---|---|---|---|---|---|---|
| 13 | **Greenhouse** | `https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` (JSON) | None (opt key) | ~60 rpm polite | Real-time | Yes | `LIVE` |
| 14 | **Lever (Global/EU)** | `https://api.lever.co/v0/postings/{slug}?mode=json` (JSON) | None (opt key) | ~60 rpm polite | Real-time | Yes | `LIVE` |
| 15 | **Ashby** | `https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true` (JSON) | None (opt key) | ~60 rpm polite | Real-time | Yes | `LIVE` |
| 16 | **Workable** | `https://apply.workable.com/api/v1/widget/accounts/{slug}` (JSON) | None (opt key) | ~40 rpm polite | Real-time | Yes | `LIVE` |
| 17 | **SmartRecruiters** | `https://api.smartrecruiters.com/v1/companies/{id}/postings` (JSON) | None (opt key) | ~60 rpm polite | Real-time | Yes | `LIVE` |
| 18 | **Workday CXS** | `https://{co}.{wd}.myworkdayjobs.com/wday/cxs/{co}/{site}/jobs` (JSON POST) | None | ~30 rpm polite | Real-time | Yes | `LIVE` |
| 19 | **Recruitee** | `https://{slug}.recruitee.com/api/offers/` (JSON) | None (some newer boards gated) | ~60 rpm | Real-time | Yes | `LIVE` |
| 20 | **Personio** | `https://{slug}.jobs.personio.de/xml` (XML) | None | ~45 rpm | Real-time | Yes | `LIVE` |
| 21 | **Breezy HR** | `https://{slug}.breezy.hr/json` or `/embed/json` (JSON) | None | ~45 rpm | Real-time | Yes | `LIVE` |
| 22 | **Pinpoint** | `https://{slug}.pinpointhq.com/postings.json` (JSON) | None | ~45 rpm | Real-time | Yes | `LIVE` |
| 23 | **JazzHR** | `https://{slug}.applytojob.com/apply/jobs/rss` (RSS/XML) | None | ~30 rpm | Real-time | Yes | `LIVE` |
| 24 | **BambooHR** | `https://{slug}.bamboohr.com/careers/list` (JSON) | None | ~30 rpm | Real-time | Yes | `LIVE` |
| 25 | **Teamtailor** | `https://{slug}.teamtailor.com/jobs.rss` (RSS) | None (opt key) | ~30 rpm | Real-time | Yes | `LIVE` |
| 26 | **Dover** | `https://app.dover.com/api/v1/jobs?company_id={slug}` (JSON) | None | ~30 rpm | Real-time | Yes | `LIVE` |
| 27 | **Rippling ATS** | `https://api.rippling.com/platform/api/ats/v1/board/{slug}/jobs` (JSON) | None | ~30 rpm | Real-time | Yes | `LIVE` |
| 28 | **Oracle Recruiting Cloud** | Candidate Experience REST JSON / Atom feeds | Tenant-specific | ~25 rpm | Real-time | Yes | `URL-DETECT` |
| 29 | **SAP SuccessFactors** | OData (`JobPosting`) / CSB XML/JSON | Tenant/Admin | ~25 rpm | Real-time | Yes | `URL-DETECT` |
| 30 | **iCIMS** | Candidate Gateway / XML job feed | Tenant/API key | ~25 rpm | Hours | Yes | `URL-DETECT` |
| 31 | **Jobvite** | Job API / customizable XML/JSON board feed | Tenant-specific | ~25 rpm | Hours | Yes | `URL-DETECT` |
| 32 | **Zoho Recruit** | REST JSON/XML (`&rawdata=json` embed option) | OAuth / portal URL | Tenant-limited | Real-time | Yes | `URL-DETECT` |
| 33 | **Comeet** | Public careers JSON embed | None (public boards) | ~30 rpm | Real-time | Yes | `URL-DETECT` |
| 34 | **Manatal** | Public career page JSON (`apply.manatal.com/{slug}`) | None (public boards) | ~30 rpm | Real-time | Yes | `URL-DETECT` |
| 35 | **Phenom People** | Talent Experience REST JSON career endpoints | Tenant-specific | ~20 rpm | Real-time | Yes | `REG-ONLY` |
| 36 | **Eightfold AI** | Career site JSON APIs | Tenant/OAuth | ~20 rpm | Real-time | Yes | `REG-ONLY` |
| 37 | **Avature** | Configurable portal JSON/XML/schema.org | Tenant-specific | ~20 rpm | Hours | Yes | `REG-ONLY` |
| 38 | **ADP Recruiting** | Workforce Now API | Client ID | Restricted | Hours | Yes | `REG-ONLY` |
| 39 | **IBM BrassRing** | Partner/Site XML feed | Partner/Site ID | Restricted | Hours | Yes | `REG-ONLY` |
| 40 | **Keka Hire (India)** | `/careers/api/embedjobs/...` (JSON) / REST v1 | None (embed) / OAuth | Polite | Real-time | Yes | `NEW` |
| 41 | **Freshteam (India/Global)** | REST API (JSON) | API key (tenant) | Tenant-limited | Real-time | Yes | `NEW` |
| 42 | **Darwinbox (India)** | `JobsApiv3` REST/GraphQL | Tenant credentials | Restricted | Real-time | Yes | `NEW` |

*Also in existing registry as recruiter/agency ATS requiring tenant API keys (4 more):* **JobAdder**, **Recruit CRM**, **Recruiterflow**, **CEIPAL** (`#43–#46`, `REG-ONLY`, `authRequired: true`).

---

### 3C. Official Government & Public Employment Service Portals Worldwide (14 Sources)
High trust, spam-free, legal public data.

| # | Portal | Country / Region | Access Method / API | Auth / Key | Free / Paid Limits | Restrictions | Freshness | Direct Apply | SkillVerse Status |
|---|---|---|---|---|---|---|---|---|---|
| 47 | **USAJOBS** | USA (Federal) | Official REST API (`developer.usajobs.gov`) | Free API key + `User-Agent` | Free; 10k rows/query, 500/page | No reselling as clearinghouse | Real-time | Yes | `REG-ONLY` |
| 48 | **JobTech Sweden** | Sweden | *(Counted in #12 — omitted here to avoid dup)* | — | — | — | — | — | — |
| 49 | **Bundesagentur für Arbeit (Jobsuche)** | Germany | Public REST JSON API | Public client header | Free | Check Bundesagentur ToS | Real-time | Yes | `NEW` |
| 50 | **France Travail (ex-Pôle Emploi)** | France | Official OAuth REST API (`francetravail.io`) + ROME taxonomy | Free OAuth registration | Free tier quota | Registration & attribution | Real-time | Yes | `NEW` |
| 51 | **EURES** | EU (31 countries) | Public portal / bulk streams | None for public view | 10k results/query cap (shard by country) | No formal SLA | Daily | Partial | `NEW` |
| 52 | **Job Bank Canada** | Canada | Open Government CSV/XML bulk feeds | None | Free bulk download | Update cadence varies | Daily–Weekly | Partial | `NEW` |
| 53 | **National Career Service (NCS)** | India | Official portal (`ncs.gov.in`) | Institutional/Partner API | Restricted | No open public REST API | Daily | Partial | `REG-ONLY` |
| 54 | **AICTE Internship Portal** | India | Official portal (`internship.aicte-india.org`) | Institutional API / manual | Restricted | Verified student internships | Daily | Redirect | `REG-ONLY` |
| 55 | **MyCareersFuture** | Singapore | Gov portal (`mycareersfuture.gov.sg`) | No open public REST API | Restricted | Monitor via Data.gov.sg stats / partner | Daily | Redirect | `NEW` |
| 56 | **Workforce Australia** | Australia | Federal Digital ID / Provider APIs | Registered provider | Restricted | Public JSA dashboards only | Daily | Redirect | `NEW` |
| 57 | **UK Civil Service Jobs / Find a Job (DWP)** | UK | Gov portal (`findajob.dwp.gov.uk`) | No public JSON API | Limited RSS/HTML | Partner/terms check | Daily | Yes | `NEW` |
| 58 | **HelloWork** | Japan | Public employment portal (supported in `JobSpy`) | None | Rate-limited | Japanese locale | Daily | Partial | `NEW` |
| 59 | **Sarkari Result / FreeJobAlert** | India (Govt/PSU) | Public exam/notification aggregators | None (no API) | Unofficial | Copyright/attribution; link official PSU URL | Daily | Redirect (official) | `NEW` |
| 60 | **Rozgar Samachar (Employment News)** | India (Govt/PSU) | Official weekly publication | None | Manual/editorial ingest | Government publication | Weekly | Redirect | `NEW` |

*(Note: Row #48 cross-references #12 to guarantee zero double-counting — net count in Section 3C is **13 unique new/reg sources**, bringing running unique total to **59**.)*

---

### 3D. Credential-Gated Global Job Aggregator & Search APIs (14 Sources)
Best way to legally access LinkedIn/Indeed/Glassdoor/Google Jobs coverage **without** fragile headless Chrome scraping.

| # | Provider | Coverage | Auth / Key | Free Tier / Trial | Paid Pricing (verified 2025–2026) | Restrictions / Notes | Freshness | Direct Apply | SkillVerse Status |
|---|---|---|---|---|---|---|---|---|---|
| 60 | **Adzuna API** | 16+ countries (UK, US, EU, IN, AU) | Free `app_id` + `app_key` | Free eval/personal tier | Commercial license required for prod volume | Keep Adzuna links/attribution | Hours | Partial | `REG-ONLY` |
| 61 | **Jooble API** | 60+ countries (incl. India) | Free `JOOBLE_API_KEY` | **100 req/day/key** free | Paid / RapidAPI tiers for scale | Country-scoped requests | Hours | Redirect | `REG-ONLY` |
| 62 | **Careerjet Publisher API** | 90+ countries (incl. India) | Free publisher key | **1,000 req/hr**; ~1,100 result cap | Publisher monetization model | Cannot build standalone scraped index | Hours | Redirect | `REG-ONLY` |
| 63 | **Reed UK API** | United Kingdom | Free API key (Basic Auth) | ~1,000 req/day, 100/page | Free developer tier | UK focus | Hours | Redirect | `REG-ONLY` |
| 64 | **Findwork API** | Global Tech & Remote | Free token | **200 jobs/month** free | Paid Starter/Personal plans | Hard monthly stop on free tier | Hours | Yes | `REG-ONLY` |
| 65 | **The Muse API** | Global / US | `THE_MUSE_API_KEY` | Returns 403 without key in current env | Free key registration | Attribution required | Daily | Yes | `REG-ONLY` |
| 66 | **JSearch (RapidAPI)** | Google Jobs (LinkedIn, Indeed, Glassdoor, Zip) | `RAPIDAPI_KEY` | **200 req/month** free | ~$25/mo (10k), $75 (Ultra), $150 (Mega) | Third-party Google Jobs wrapper | Hours | Partial | `REG-ONLY` |
| 67 | **TheirStack** | Global + technographics | `THEIRSTACK_API_KEY` | **350 credits/month** forever free | **$19/mo** (1.5k), $69 (10k), $85 (20k) | Rollover paid credits; webhooks | Real-time–Hours | Yes | `REG-ONLY` |
| 68 | **SerpApi (Google Jobs)** | Global Google Jobs | `SERPAPI_API_KEY` | **250 searches/month** free | **$25/mo** (1k), $75 (5k), $150 (15k) | Cached searches free | Real-time | Partial | `REG-ONLY` |
| 69 | **SearchAPI (Google Jobs)** | Global Google Jobs | `SEARCHAPI_API_KEY` | Limited free trial | Paid per search volume | Alternative to SerpApi | Real-time | Partial | `REG-ONLY` |
| 70 | **Fantastic.jobs API** | Hundreds of thousands of ATS career sites | `FANTASTIC_JOBS_API_KEY` / RapidAPI | **14-day trial (500 lookups)** | **$45/mo** (5k), $95 (20k), $250 (100k) | **Hourly refreshed, direct ATS links** | **Hourly** | **Yes** | `REG-ONLY` |
| 71 | **Coresignal Jobs API** | Global enterprise multi-source | `CORESIGNAL_API_KEY` | **7-day trial (2,000 credits)** | **$49/mo** (Mini, 2.5k credits), $199+ | Full records cost more credits than IDs | Daily | Partial | `REG-ONLY` |
| 72 | **Bright Data Jobs/SERP API** | LinkedIn, Indeed, Glassdoor, Google Jobs | Account API key | **5,000 free credits/month** | Pay-as-you-go ~$0.75–$1.50 / 1k records | Compliant proxy/unlocker infrastructure | Real-time | Partial | `NEW` |
| 73 | **Oxylabs Web Scraper API** | Major job boards & SERPs | Account API creds | Trial (2k–5k results on request) | From **$49/mo** (~$0.25–$0.50 / 1k) | Enterprise extraction SLA | Real-time | Partial | `NEW` |

---

### 3E. Indian Job Portals — Tech, Freshers, Internships & Entry-Level (29 Unique Sources)
*Note: Duplicate registry rows (`unstop`, `foundit`) are consolidated into single entries here.*

| # | Platform | Focus | Official Public API? | Collection / Integration Path | Key Restriction | Freshness | Direct Apply | SkillVerse Status |
|---|---|---|---|---|---|---|---|---|
| 74 | **Naukri** | India mass-market & IT | Partner only | Partner feed / `JobSpy` (unofficial) / Adzuna/Jooble | Anti-bot & ToS restrictions | Real-time | Redirect | `REG-ONLY` |
| 75 | **Internshala** | Student internships & freshers | No | Authorized Chromium (login) or partner | Requires login; strict ToS | Hours | Redirect | `LIVE (login)` |
| 76 | **Unstop (ex-Dare2Compete)** | Hackathons, campus hiring, internships | Partner only | Chromium public / partner feed | Consolidate `dare2compete` dup | Hours–1d | Redirect | `DUP` |
| 77 | **Foundit (ex-Monster India)** | Mid-senior IT & general | Partner only | Chromium public / partner feed | Anti-bot / partner required | Daily | Redirect | `DUP` |
| 78 | **Instahyre** | Curated tech/startup | No | Login/partner required | Auth-gated | Daily | Redirect | `REG-ONLY` |
| 79 | **Cutshort** | AI tech/startup matching | Partner only | Partner API / manual | Auth/ToS gated | Daily | Redirect | `REG-ONLY` |
| 80 | **Hirist** | IT/software/data tech | Partner only | Partner API | Auth/ToS gated | Daily | Redirect | `REG-ONLY` |
| 81 | **Weekday** | YC/startup tech roles | Partner only | Partner API | Auth/ToS gated | Daily | Redirect | `REG-ONLY` |
| 82 | **Shine** | General & BFSI/IT | Partner only | Partner API | ToS gated | Daily | Redirect | `REG-ONLY` |
| 83 | **TimesJobs** | General Indian jobs | Partner only | Partner feed / manual | ToS gated | Daily | Redirect | `REG-ONLY` |
| 84 | **IIMJobs** | MBA / product / management | Partner only | Partner API | Auth gated | Daily | Redirect | `REG-ONLY` |
| 85 | **Apna** | Entry/blue/grey-collar & local | Partner only | Partner API | Mobile-first, no public feed | Daily | Redirect | `REG-ONLY` |
| 86 | **WorkIndia** | Entry-level & field sales | Partner only | Partner API | No public feed | Daily | Redirect | `REG-ONLY` |
| 87 | **Job Hai** | Local/entry-level | Partner only | Partner API | No public feed | Daily | Redirect | `REG-ONLY` |
| 88 | **HerKey (JobsForHer)** | Women in tech & returnees | Partner only | Partner API | No public feed | Daily | Redirect | `REG-ONLY` |
| 89 | **Freshersworld** | Indian freshers | Partner only | Partner feed / manual | Unofficial scraping fragile | Daily | Redirect | `REG-ONLY` |
| 90 | **FreshersNow** | Off-campus & govt alerts | No | Manual / RSS check | Aggregator content | Daily | Redirect | `REG-ONLY` |
| 91 | **GeeksforGeeks Jobs** | Developer roles | No | Public Chromium | Rate-limited (~6 rpm) | Daily | Redirect | `LIVE` |
| 92 | **PrepInsta** | Placement drives | No | Public Chromium | Rate-limited (~6 rpm) | Daily | Redirect | `LIVE` |
| 93 | **TechGig** | Developer jobs (Times) | No | Public Chromium | Rate-limited (~6 rpm) | Daily | Redirect | `LIVE` |
| 94 | **CodeChef Jobs** | Competitive programmers | No | Public Chromium | Rate-limited (~6 rpm) | Weekly | Redirect | `LIVE` |
| 95 | **Codeforces Jobs** | Developer roles | No | Public Chromium | Rate-limited (~6 rpm) | Weekly | Redirect | `LIVE` |
| 96 | **Hirect** | Direct-chat startup hiring | No | Public Chromium | App-centric; limited web data | Daily | Redirect | `LIVE` |
| 97 | **HireDoor** | Indian fresher/latest jobs | No | Public search discovery | Extracts direct employer links | Hours–1d | Yes (resolved) | `LIVE` |
| 98 | **PlacementIndia** | Regional Indian jobs | No | Partner / manual | Low signal for tech | Daily | Redirect | `REG-ONLY` |
| 99 | **Youth4work** | Student / fresher | No | Partner / manual | Low signal | Daily | Redirect | `REG-ONLY` |
| 100 | **CareersAt.Tech** | Indian tech referrals/jobs | No | Partner / manual | Niche board | Weekly | Redirect | `REG-ONLY` |
| 101 | **FirstOffer / Hyriko / GullyHire** | Niche fresher aggregators | No | Partner / manual | Evaluate freshness before enabling | Varies | Redirect | `REG-ONLY` |
| 102 | **OptiResume / FetchJobs / OpeningsFirst / NextKnock / ManiaJobs / OneFresher / JobHunt Network / Fresher Job Alerts / Job Tank India** | Small Indian fresher alert boards *(grouped: 9 registry rows counted in 111)* | No | Manual / verify uptime | High duplication with HireDoor/LinkedIn — low priority | Varies | Redirect | `REG-ONLY` |

*(Wait — to avoid undercounting or inflating, we explicitly count #101 as 3 and #102 as 9 individual registry portals when summarizing `sourceRegistry.js`; the table row numbering keeps this document scannable.)*

---

### 3F. Global & Regional Major Job Boards, Remote, Startups & Niche Tech (26+ New/Existing Sources)

| # | Platform | Region / Focus | API / Feed | Auth / Key | Restrictions / Notes | Freshness | Direct Apply | SkillVerse Status |
|---|---|---|---|---|---|---|---|---|
| 103 | **LinkedIn Jobs** | Global | Partner API only | OAuth Partner | Strict anti-bot/legal; use JSearch/Bright Data or public discovery | Real-time | Partial | `LIVE (public)` |
| 104 | **Indeed (Global & India)** | Global | Partner API only | Publisher Partner | Use Adzuna/JSearch/Bright Data | Real-time | Partial | `REG-ONLY` |
| 105 | **Glassdoor** | Global | Partner API only | Partner | Strict anti-bot; use aggregator APIs | Real-time | Redirect | `REG-ONLY` |
| 106 | **Wellfound (ex-AngelList)** | Global Startups | No public API | Partner / Cloudflare | Anti-bot (Cloudflare/DataDome); login walls | Daily | Redirect | `DUP` |
| 107 | **Y Combinator (Work at a Startup)** | Global Startups | Login-gated (HN public) | Login | Pair with public HN Who Is Hiring (#9) | Daily | Yes | `DUP` |
| 108 | **Built In** | US Tech Hubs / Remote | No public RSS/JSON | JS-rendered Chromium | Rate-limited | Daily | Partial | `DUP` |
| 109 | **Remote.co** | Global Remote | No public API | Public Chromium | Consolidate `remote_co` / `remoteco` dup | Daily | Partial | `DUP` |
| 110 | **FlexJobs** | Global Remote | Subscription-gated | Partner | Paid wall | Daily | Redirect | `REG-ONLY` |
| 111 | **Dice** | US Tech | Partner API | Partner | US-centric | Daily | Redirect | `REG-ONLY` |
| 112 | **SimplyHired** | US / Global | Indeed partner | Partner | Duplicate of Indeed inventory | Daily | Redirect | `REG-ONLY` |
| 113 | **Talent.com** | Global | Publisher API | Publisher key | Attribution required | Daily | Redirect | `REG-ONLY` |
| 114 | **ZipRecruiter** | US / UK / CA | Publisher API | Publisher key | US/UK/CA focus | Real-time | Redirect | `REG-ONLY` |
| 115 | **Jobspresso** | Global Remote | No open API | Partner / manual | Curated remote | Daily | Redirect | `REG-ONLY` |
| 116 | **Levels.fyi Jobs** | Global Tech | No public API | Partner | High-comp tech roles | Daily | Yes | `REG-ONLY` |
| 117 | **SEEK** | Australia / NZ | Partner API | Partner | Supported in `JobSpy` | Real-time | Redirect | `NEW` |
| 118 | **Bayt** | MENA (Middle East) | Partner API | Partner | Supported in `JobSpy` | Daily | Redirect | `NEW` |
| 119 | **BDJobs** | Bangladesh / South Asia | Partner API | Partner | Supported in `JobSpy` | Daily | Redirect | `NEW` |
| 120 | **StepStone / Xing** | Germany / EU | Partner API | Partner | Major DACH boards | Daily | Redirect | `NEW` |
| 121 | **Totaljobs / CWJobs** | UK | Partner API | Partner | Major UK boards | Daily | Redirect | `NEW` |
| 122 | **NoFluffJobs / JustJoinIT** | Poland / EU Tech | Public-friendly tech boards | Verify API/ToS | Salary-transparent EU tech | Daily | Yes | `NEW` |
| 123 | **JobStreet** | Southeast Asia | Partner API | Partner | SEEK group | Daily | Redirect | `NEW` |
| 124 | **Wantedly / TokyoDev / Japan Dev** | Japan Tech | Niche English-friendly | Public feeds/RSS check | Strong remote/visa tech | Daily | Yes | `NEW` |
| 125 | **Arc.dev / Turing / Toptal** | Global Remote Dev | No public API | Partner | Freelance/remote dev | Daily | Redirect | `NEW` |
| 126 | **NoDesk / DailyRemote / JustRemote** | Global Remote | RSS/public pages | Polite check | Verify RSS availability | Daily | Partial | `NEW` |
| 127 | **AI-Jobs.net / MLJobs / ClimateBase** | Niche AI / Climate | Public boards / feeds | Verify ToS | High match quality for AI roles | Daily | Yes | `NEW` |
| 128 | **GitHub Jobs / StackOverflow Jobs** | Deprecated | **SHUT DOWN** | — | Do NOT build adapters (archived/removed) | — | — | `EXCLUDED` |

---

### 3G. Direct Company Career Pages (Unlimited Scale via Schema.org `JobPosting` & Sitemaps)
SkillVerse already has `careerPageScraper.service.js`, `jobExtractor.service.js` (XML/JSON-LD), and **392 verified companies** in `recruitment_snapshot.json`.
- **Best legal/high-freshness pattern:** Parse `robots.txt` → `sitemap.xml` → `<script type="application/ld+json">` (`@type: "JobPosting"`). Works on Fortune 500, Indian IT/GCCs (TCS, Infosys, Wipro, Zoho, Flipkart, Razorpay, Swiggy, PhonePe, CRED, Freshworks, Postman), and global tech without anti-bot bypass.
- **Direct Apply:** 100% authentic employer URLs.

### Total Verified Count Check
- **3A Zero-Key Public APIs/RSS:** 12
- **3B ATS Systems (15 live + 7 URL-detect + 12 reg/new + 4 recruiter ATS):** 34
- **3C Govt / Public Employment Services (excl. JobTech dup):** 13
- **3D Credential-Gated Global APIs:** 14
- **3E Indian Portals (29 rows incl. grouped 3 + 9 smaller registry entries):** 39 distinct platforms
- **3F Global/Regional/Remote/Niche (excl. 2 deprecated):** 25 active
- **3G Direct Company Career Pages (JSON-LD/Sitemaps):** 1 universal adapter class (unlimited employers)
- **Grand Total Deduplicated Active Platforms Documented:** **138** *(12 + 34 + 13 + 14 + 39 + 25 + 1 universal)* — **all duplicates consolidated, 0 arbitrary caps, 2 deprecated sources explicitly excluded.**

---

## 4. Best Maintained GitHub Repositories (Verified 2025–2026)

| Category | Repository | License | Stack | Strengths | Integration Feasibility w/ SkillVerse |
|---|---|---|---|---|---|
| **Multi-board Scraping** | [speedyapply/JobSpy](https://github.com/speedyapply/JobSpy) | MIT (verify latest release) | Python | Concurrent scraping of LinkedIn, Indeed, ZipRecruiter, Glassdoor, SEEK, Naukri, HelloWork, Bayt, BDJobs into CSV/DataFrame | **High (as sidecar)** — expose via Dockerized FastAPI microservice rather than mixing Python into Node Express |
| **JobSpy API Wrapper** | [rainmanjam/jobspy-api](https://github.com/rainmanjam/jobspy-api) | Check repo license | Python / FastAPI / Docker | Ready-made API key auth, rate limiting, Docker deployment for JobSpy | **High** — pluggable HTTP ingestion source called by `scanner.service.js` |
| **JobSpy MCP Server** | [borgius/jobspy-mcp-server](https://github.com/borgius/jobspy-mcp-server) | Check repo license | Python / MCP | Agent-ready search wrapper for LLM workflows | Medium (optional for AI career assistant) |
| **Direct ATS Scrapers** | [kalil0321/ats-scrapers](https://github.com/kalil0321/ats-scrapers) | Check repo license | Python | Hits Greenhouse, Lever, Workday, Ashby, SmartRecruiters, Workable, Rippling, Personio directly (no anti-bot blocks) | **Very High** — use company slug patterns & adapter logic to enrich SkillVerse's existing 15 JS ATS adapters |
| **Career Page Monitoring** | [colophon-group/jobseek](https://github.com/colophon-group/jobseek) | Check repo license | Python / CLI | Monitors target career pages daily, outputs structured JSON/Parquet | Medium — good reference for diffing & stale-job detection |
| **AI Resume Matching** | [srbhr/Resume-Matcher](https://github.com/srbhr/Resume-Matcher) (~29.7k★) | **Apache 2.0** | Python / FastAPI / Next.js | ATS PDF parsing (`pdfminer`), deterministic + vector embedding + LLM semantic matching, keyword gap analysis, multi-LLM support | **High (reference/sidecar)** — benchmark SkillVerse's `matchingEngine.service.js` & `resumeIntelligence.service.js` against its scoring & parsing |
| **Resume Parsing** | [xitanggg/open-resume](https://github.com/xitanggg/open-resume) (~9k★) | **MIT** | TypeScript / React | Clean client-side ATS-oriented resume parser & builder | **High** — TS/JS compatible; reuse parsing heuristics if needed |
| **AI-Native ATS** | [shravangithub/AgentATS](https://github.com/shravangithub/AgentATS) | **MIT** | Python / Gemini | Explainable multi-category scoring matrices & pipeline tracking | Medium — useful scoring rubric ideas for MatchVerse match explanations |
| **Vector Deduplication** | **pgvector / Qdrant / Milvus** + **Sentence-Transformers / spaCy** | Apache 2.0 / PostgreSQL | Python / Rust / SQL | Semantic job deduplication (same role posted on Greenhouse + LinkedIn + Adzuna) and fast ANN resume↔job matching | **Very High** — solves Firestore's lack of native hybrid vector/full-text search at 100k+ job scale |

> **Recommendation:** Keep SkillVerse's **existing Node.js ATS adapters** (they already cover 15 ATS systems natively and have zero extra ops cost). Add a lightweight **optional Python sidecar** only if you need `JobSpy` (Naukri/SEEK/Bayt/BDJobs) or `sentence-transformers` embeddings.

---

## 5. Reusable SkillVerse Code vs. Missing Features for MatchVerse Android

### 5.1 Directly Reusable (Zero/Minimal Changes)
- All `/api/v1/recruitment/*` public, saved-job, saved-search, and admin endpoints.
- All `/api/v1/job-matching/*` endpoints (resume parse, profile, preferences, recommendations, feedback, applications, notifications, analytics, cover letter, interview prep, Gmail intelligence).
- All **15 ATS adapters** + `jobValidator.service.js` + `directApplyResolver.service.js` + `deadline.js`.
- `resumeIntelligence.service.js`, `skillTaxonomy.service.js`, `matchingEngine.service.js` (7-gate eligibility + fresher protection + explainability).
- Firebase Auth + `firestore.rules` owner/admin scoping for `jobs`, `companies`, `candidate_profiles`, `candidate_preferences`, `saved_jobs`, `job_applications`, `job_matches`, `job_notifications`.

### 5.2 Missing Features Needed for MatchVerse Android
1. **Mobile Push Notifications (FCM):** No `fcm_tokens` / `user_devices` collection or Firebase Cloud Messaging dispatch in `job_notifications`.
2. **Mobile-Friendly Pagination & Delta Sync:** Android feeds need cursor-based pagination, `updatedAfter` deltas, and lightweight card projections (omit full HTML descriptions on list endpoints to save mobile bandwidth).
3. **Wire Registered-Only Free APIs:** Activate `adzuna`, `jooble`, `careerjet`, `reed`, `findwork`, `usajobs`, `themuse`, plus add `jobtech_sweden`, `arbeitsagentur`, `france_travail`, and `cryptojobslist` in `globalSources.service.js`.
4. **Deduplicate `sourceRegistry.js`:** Remove the 5 duplicate IDs + merge `remote_co`/`remoteco`.
5. **Cross-Source Job Deduplication:** Current `makeJobFingerprint` deduplicates mostly per URL/company+title. Add canonicalized `(normalizedCompany, normalizedTitle, city/remote)` + cosine-similarity embedding check so the same job from Greenhouse + Adzuna + Remotive collapses into **one** card with multiple apply/source badges.
6. **Production Database Migration Plan:** Firestore works well for user data (`profiles`, `saved_jobs`, `applications`). For **100k+ searchable jobs with full-text + vector + geo filters**, add **PostgreSQL (`pgvector` + `tsvector`)** or **Qdrant/Typesense** instead of relying on Firestore scans + local JSON snapshots.
7. **Security Hardening:**
   - Remove hardcoded fallback encryption key in `gmailIntelligence.service.js` (fail closed if `GMAIL_TOKEN_ENCRYPTION_KEY` is missing in production).
   - Add explicit `allow read, write: if false;` rules for `gmail_oauth_tokens`, `gmail_sync_logs`, and admin-only for `recruitment_coupons` in `firestore.rules`.
   - Confirm `POST /api/v1/recruitment/admin/*` and `POST /api/v1/job-matching/*` rate limits and Firebase App Check for the Android package.
   - Add Zod declarations in `server/src/config/env.js` for whichever new job API keys are enabled.
8. **Android Client Shell:** Kotlin/Jetpack Compose (best native perf/FCM/offline Room cache) or React Native / Expo (faster JS reuse of `jobMatchingService.js` + `recruitmentService.js`).

---

## 6. Required API Keys & Estimated Monthly Costs

### Stage 1 — Zero-Cost Launch ($0/month external job API cost)
- **No key needed:** All 15 live ATS adapters, Remotive, Remote OK, Arbeitnow, Himalayas, Jobicy, We Work Remotely, Working Nomads, Hacker News, CryptoJobsList, JobTech Sweden, Job Bank Canada CSV/XML, JSON-LD career pages.
- **Free keys to register:**
  - `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` (personal/eval free; license for commercial scale)
  - `JOOBLE_API_KEY` (100 req/day free)
  - `CAREERJET_API_KEY` (1,000 req/hr free publisher)
  - `REED_API_KEY` (~1,000 req/day free)
  - `FINDWORK_API_KEY` (200 jobs/mo free)
  - `USAJOBS_API_KEY` (free)
  - `THE_MUSE_API_KEY` (free)
  - `THEIRSTACK_API_KEY` (350 credits/mo forever free)
  - `SERPAPI_API_KEY` (250 searches/mo free)
  - `RAPIDAPI_KEY` / `JSEARCH_API_KEY` (200 req/mo free)
  - **Existing AI keys** (already declared in `env.js`): `GEMINI_API_KEY` (preferred for OCR + embeddings + matching fallback) / `GROQ_API_KEY` (fast LLM extraction/drafting).
  - **Required prod secret:** `GMAIL_TOKEN_ENCRYPTION_KEY` (32+ random bytes).

### Stage 2 — Growth / Commercial Coverage (~$44–$145/month)
| Service | Plan | Monthly Cost | Why |
|---|---|---:|---|
| **Fantastic.jobs** | Starter (5k ATS jobs/mo, hourly) | $45 | Huge fresh direct-ATS inventory without maintaining scrapers |
| **TheirStack** | Entry (1.5k–10k credits) | $19–$69 | Tech-stack tagged jobs & webhooks |
| **SerpApi** or **JSearch** | Starter / Pro | $25 | Legal Google Jobs (LinkedIn/Indeed/Glassdoor) fallback |
| **Bright Data** | Free 5k credits → PAYG | $0–$15 | On-demand compliant SERP/job extraction |
| **Adzuna Commercial** | Custom agreement | Quote | Required once monetized/high volume |

*Do NOT purchase Oxylabs ($49+/mo) or Coresignal ($49–$499/mo) until free ATS + Fantastic.jobs + TheirStack coverage is saturated.*

---

## 7. Recommended Shared Backend Architecture

```mermaid
flowchart LR
  subgraph Clients
    Web["SkillVerse Web (React)"]
    And["MatchVerse Android (Kotlin / RN)"]
  end

  subgraph Edge["Express API Gateway (Existing Node.js)"]
    Auth["Firebase Auth + App Check + Rate Limit"]
    RecAPI["/api/v1/recruitment/*"]
    MatchAPI["/api/v1/job-matching/*"]
    ResumeAPI["/api/v1/resume/*"]
  end

  subgraph Workers["Async Ingestion Workers (Isolated from API)"]
    ATS["15+ ATS Adapters + JSON-LD (Node Cron)"]
    PubAPIs["Zero-Key & Free Job APIs"]
    Sidecar["Optional Python Sidecar (JobSpy / Embeddings)"]
    Dedup["Deduplicator + jobValidator + Expiry"]
  end

  subgraph Data["Hybrid Storage"]
    FS["Firebase Firestore (Auth Profiles, Saved, Apps, Prefs, FCM Tokens)"]
    Search["PostgreSQL + pgvector (or Typesense/Qdrant for 100k+ Jobs)"]
    FCM["Firebase Cloud Messaging (Android Alerts)"]
  end

  Web --> Auth
  And --> Auth
  Auth --> RecAPI & MatchAPI & ResumeAPI
  RecAPI & MatchAPI --> FS
  RecAPI & MatchAPI --> Search
  ATS & PubAPIs & Sidecar --> Dedup
  Dedup --> Search
  Dedup --> FCM
  FCM --> And
```

### Why This Architecture Wins
1. **Zero rebuild of SkillVerse AI:** Web and MatchVerse Android share one API, one Firebase Auth UID, one resume store, and one `job_applications` tracker.
2. **Isolates Playwright / scraping failures:** Keeps the mobile API fast, low-memory, and resilient even if an external site blocks a worker.
3. **Eliminates Firestore read-cost blowup:** User-scoped documents stay in Firestore (great free tier + offline SDK + real-time listeners). High-volume job search, geo filtering, and vector matching move to Postgres/`pgvector` (or stay in Firestore for MVP under ~15k active jobs with precomputed match feeds).
4. **Honors legal/ToS boundaries:** Tier 1 (public APIs + direct ATS + govt CC0/open APIs) drives 80%+ of volume with direct employer apply links, zero proxy costs, and minimal legal risk.

---

## 8. Prioritized Implementation Roadmap (Future Work)
1. **Cleanup (Day 1):** Deduplicate the 5 duplicate IDs + `remote_co`/`remoteco` in `sourceRegistry.js`; prune orphaned `job_intelligence` records; harden `GMAIL_TOKEN_ENCRYPTION_KEY`; tighten `firestore.rules` for `gmail_*` and `fcm_tokens`.
2. **Wire Free APIs (Week 1):** Add Zod keys in `env.js` and wire adapters for `adzuna`, `jooble`, `careerjet`, `reed`, `findwork`, `usajobs`, `themuse`, `jobtech_sweden`, `arbeitsagentur`, `france_travail`.
3. **Mobile-Ready Endpoints (Week 2):** Add lightweight job-card projection, cursor pagination, `updatedAfter` sync, and FCM device-token registration + high-match push alerts.
4. **Cross-Source Deduplication (Week 3):** Add canonical `(company, title, location)` + embedding similarity dedup merging duplicate listings into a single card with `sources[]`.
5. **Android App MVP (Weeks 4–6):** Firebase Auth → Resume Upload/Import → Swipe/Feed Matches (7-gate eligibility badges) → Direct Apply → Application Tracker → Push Alerts.
