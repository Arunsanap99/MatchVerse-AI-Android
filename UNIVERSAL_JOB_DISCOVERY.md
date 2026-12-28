# MatchVerse AI — Universal Job Discovery Architecture

Last verified: `2026-12-28`

## Pipeline Overview

```text
SourcePolicyRegistry (control.ts / sourceCatalog.ts)
  → Company Discovery & Identity Resolution (companyBrand.ts / enrich-companies.ts)
  → ATS Board Registry (urlVerifier.ts: 606 live boards across 15+ providers + 8 expanded ATS)
  → API-First Collection (adapters/ats.ts, expandedAts.ts, zeroKey.ts, devsunite.ts)
  → Normalization & Salary Parsing (validator.ts, salary.ts)
  → Universal Direct Application URL Resolver (universalResolver.ts, directApply.ts, devsuniteResolver.ts)
  → Evidence-Based Active Vacancy Verifier (activeVacancyVerifier.ts)
  → Deduplication & Idempotent Upsert (dedup.ts, runner.ts)
  → Canonical Company Logo Cache (companyBrand.ts, CompanyBrandProvider.tsx)
```

## Live Production Snapshot (2026-12-28)
- **Published jobs**: **39,039** estimated / **39,042** exact (`353` expired)
- **Companies**: **4,127** (**343** with verified `logo_url`, **359** with verified `website`)
- **Active verified ATS boards**: **606** (`boardsVersion: 606`, `expandedAtsCount: 8`)
- **Direct URL audit baseline** (`38,951` rows): **32,324 direct (83.0%)** · **6,627 listing-only (17.0%)** · **0** homepages/invalid/past-deadline
- **Supabase migrations**: `0026_company_metadata`, `0027_matchy_intelligence`, `0028_search_trgm_indexes`, `0029_direct_apply_urls`, `0030_vacancy_gate` (shadow mode) — **all 5 live**

## Source Policy Summary
| Policy Class | Examples | Status |
|---|---|---|
| Official Public ATS APIs | Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee, Rippling, Workday, Oracle Cloud, SAP SuccessFactors, JobScore, Homerun, Gupy, Softgarden, Join.com, Factorial, Breezy, Pinpoint, JazzHR, BambooHR, Teamtailor, Manatal | **Enabled** (API-first, bounded concurrency, backoff) |
| Public Open Feeds | Arbeitnow, Himalayas, Jobicy, Remote OK, Remotive, We Work Remotely, Working Nomads, JobTech Sweden (CC0), Job Bank Canada, Hacker News Algolia | **Enabled** (attribution preserved; resolved against verified ATS boards) |
| Gated / Restricted Sources | HireDoor, LinkedIn logged-in scraping, Naukri, Internshala, Unstop, Indeed, Keka (`robots.txt Disallow: /`), Darwinbox (Cloudflare) | **Disabled / Restricted** until written authorization exists |

## Security & Compliance
- SSRF guard blocks `localhost`, private IPs, `169.254.169.254`, metadata hosts, credential-bearing URLs, and non-HTTP(S) schemes.
- No paywall, login, CAPTCHA, or anti-bot bypasses.
- Unlicensed external CSVs (e.g., `AlloteMeTech` 12,244-row CSV) are not imported.
- Razorpay remains locked in `test` mode (`liveEnabled: false`, `monetizationEnabled: false`).
- `0030_vacancy_gate.sql` runs in safe shadow mode without mass-unpublishing live jobs.
