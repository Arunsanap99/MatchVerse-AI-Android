# AlloteMeTech vs MatchVerse AI — Technical Audit & Comparison

Reference repo: `https://github.com/shivam222343/AlloteMeTech` (shallow clone inspected)  
MatchVerse repo: `https://github.com/Arunsanap99/MatchVerse-AI-Android` (HEAD `80fbfb4`)

## 1. Licensing & Dataset Provenance
- **License**: No `LICENSE` file exists in `AlloteMeTech`. Under default copyright law, its source code and bundled `server/JobData/job-board-directory.csv` (**12,244** rows) are **all rights reserved** unless explicit permission is granted.
- **Decision**: Zero code and zero rows from `job-board-directory.csv` were copied into MatchVerse. All improvements are independently implemented in TypeScript for MatchVerse's Supabase/PostgreSQL architecture.

## 2. File-by-File Architectural Comparison

| Area | AlloteMeTech | MatchVerse AI | Verdict / Action |
|---|---|---|---|
| **Database** | MongoDB / Mongoose (`Company.js`, `Job.js`) | Supabase / PostgreSQL with RLS + generated `tsvector` + strict least-privilege grants | **Keep MatchVerse** (do not migrate to MongoDB) |
| **Logo discovery** (`logoFinderService.js` vs `companyBrand.ts`) | Scrapes Bing Image Search HTML; guesses `${cleanSlug}.com` from slug; calls deprecated `logo.clearbit.com`; unconditional `t2.gstatic.com/faviconV2` fallback; accepts remote SVGs | Verified employer domains only (never guessed from slug); blocks shared ATS/aggregator hosts (`devsunite.com`, `arbeitnow.*`, `himalayas.app`, etc.); JSON-LD `Organization` + raster icons + Wikidata; rejects SVGs for RN Android `<Image>`; bounded LRU cache + async queue (max concurrency 2); clean letter-tile fallback | **Keep & strengthen MatchVerse**. Reject Bing scraping, Clearbit, slug-guessing, and unverified SVGs |
| **ATS directory** (`job-board-directory.csv` vs `urlVerifier.ts`) | 12,244 rows across 8 providers: `greenhouse` (3,576), `ashby` (2,486), `workable` (1,875), `workday` (1,371), `recruitee` (1,043), `personio` (866), `rippling` (864), `lever` (163) — no license/provenance | 261 verified boards across 15 providers (`greenhouse`, `ashby`, `lever`, `recruitee`, `workable`, `smartrecruiters`, `jazzhr`, `breezy`, `pinpoint`, `rippling`, `teamtailor`, `workday`, `bamboohr`, `manatal`, `personio`) with strict official-URL verification | **Reject unverified CSV import**. Expand MatchVerse's directory only from officially verified, authorized sources |
| **Direct apply resolver** (`findMatchingAtsApplyLink` vs `jobsData.ts`) | Matches aggregator jobs to ATS boards by fuzzy title tokenization (`titleScore >= 0.72` + location bonus) and in-run cache | Separates `company_website_url`, `company_careers_url`, `job_details_url`, `apply_url`, and `apply_url_kind` (`direct`/`listing`/`unavailable`, commit `4ff18a7`); validates HTTPS & non-aggregator hosts; never fabricates URLs | **Keep MatchVerse's strict separation**; only adopt the idea of requiring exact identifier/high-confidence match before overwriting an apply URL |
| **Scheduler & sync** (`atsSchedulerService.js`, `companyJobSync.js` vs `runner.ts`) | Daily `node-cron` + `isCurrentlyRunning` flag; full `Job.aggregate` `$push: '$_id'` into memory | Controlled parallel batching with provider-specific concurrency (`workday`/`jazzhr` sequential), retry/backoff on `429`/`57014`, 24h redundant write suppression, bounded memory for Render free tier, separate `scan_runs`/`scan_errors` audit tables | **Keep MatchVerse** (avoids OOM from `$push: '$_id'` across 38k+ jobs) |
| **Job apply UX** (`useJobApply.js`) | Enforces 5/day free limit + login redirect + mailto/tel fallback | Preserves verified HTTPS employer links without blocking access behind an artificial daily cap | **Keep MatchVerse** |

## 3. Confirmed Production Issues Fixed in This Pass
1. **`/api/v1/recruitment/overview` returned `totalJobs: 0`**: `count: 'exact'` with `.or('expires_at.is.null,expires_at.gt...')` timed out on 38k+ rows and silently returned `0`. Fixed to use `count: 'estimated'` (**671ms** for `published`, **541ms** for `expired`), return `countBasis: 'estimated'` + `expiredJobs`, and **never silently return `0`** on DB error.
2. **Duplicate `0026_` migration prefix**: Renamed unapplied `0026_direct_apply_urls.sql` → `0029_direct_apply_urls.sql` so all migrations are strictly unique (`0026_company_metadata.sql`, `0027_matchy_intelligence.sql`, `0028_search_trgm_indexes.sql`, `0029_direct_apply_urls.sql`).

## 4. Legacy Failing Tests (HireDoor Authorization Audit)
Three existing tests fail in `backend/tests/`:
- `providers.test.ts:100` (`personal credentials cannot authorize restricted sources`)
- `release.test.ts:91` (`gates restricted platforms and handles location aliases`)
- `worker43.test.ts:14` (`credentials never authorize restricted sources`)

**Root cause**: Commit `cf29d4b` restored the HireDoor Playwright scraper in runtime code, whereas those 3 security tests explicitly assert that `hiredoor` is blocked by `credentialBlocker` / `supportedSource`. Per policy, **no security tests were weakened or deleted**. Product decision required: either keep `hiredoor` gated behind explicit authorization or formally update the policy and tests together.
