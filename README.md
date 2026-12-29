# MatchVerse AI

<p align="center">
  <img src="docs/screenshots/hero-banner.jpg" alt="MatchVerse AI Hero Banner" width="100%" />
</p>

**MatchVerse AI** is an AI-powered job discovery, explainable resume matching, application tracking, and career administration platform built with **Expo / React Native (Android)**, **Express + TypeScript**, **React 19 + Vite Admin Dashboard**, **Supabase (Postgres, Auth, Storage, Realtime)**, and **Firebase Firestore** (quota-aware reliability & migration).

---

## Production URLs & Releases

| Surface | URL / Reference |
| --- | --- |
| **Backend API** | [`https://matchverse-ai-android.onrender.com`](https://matchverse-ai-android.onrender.com) (`GET /health`) |
| **Web Admin Dashboard** | [`https://matchverse-admin.onrender.com`](https://matchverse-admin.onrender.com) |
| **Latest Published APK** | **[Download MatchVerse v1.0.22 APK (`28.96 MB`)](https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/download/v1.0.22/MatchVerse-arm64.apk)** · `versionCode: 38` · `ai.matchverse.careers` · [Release Notes](https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/tag/v1.0.22) *(next APK: `v1.0.23` / `>= 39`)* |
| **Latest Android OTA** | [`production` Update (`4bfe6e3`)](https://expo.dev/accounts/arun_sanap/projects/MatchVerse/updates/93993341-17db-4572-81b5-e4711e7aff73) (`runtimeVersion: 43e4327dcada7b45572766d34ae080292b3dd605`) |
| **Internal QA APK** | [`releases/MatchVerse-0034-arm64-internal.apk`](releases/MatchVerse-0034-arm64-internal.apk) (legacy internal ARM64 test build) |
| **Support** | [`matchverseai.support@gmail.com`](mailto:matchverseai.support@gmail.com) |

---

## Android App Preview

| Jobs & Explainable AI Matching | Resume Parsing & Candidate Profile |
| :---: | :---: |
| ![MatchVerse Android Jobs and AI Matching](docs/screenshots/mobile-jobs-matching.jpg) | ![MatchVerse Android Resume and Profile](docs/screenshots/resume-profile.jpg) |

---

## Architecture

```mermaid
flowchart LR
    Mobile["Android App (Expo / RN)"] --> API["Backend API (Render · Express + TS)"]
    Admin["Web Admin (Render · React 19 + Vite)"] --> API
    API --> SB[("Supabase (Postgres · Auth · Storage)")]
    API --> FS[("Firebase Firestore (Spark Free Tier)")]
    GHA["GitHub Actions (Scheduled Cron & Releases)"] --> SB
    GHA --> FS
    API --> ATS["Direct ATS & Verified Discovery"]
```

---

## Key Features

### Mobile App (`MatchVerse/`)
- **Jobs & Hiring Explorer:** Search, sort, category chips (All Jobs, Latest Hiring, Freshers, Internships, Experienced, Remote, Campus, Off-Campus, Companies, Saved Jobs), location/company filters, localized salary labels, and pagination.
- **Direct Application Actions:** Supports verified **`Apply Now`** (official employer/ATS or exact canonical LinkedIn vacancy URL), **`Email Apply`** (`mailto:` hiring-only contacts), and **`Contact HR`** (`tel:` HR-context numbers). Unresolved aggregator listings are excluded from public feeds.
- **Explainable AI Matching:** Private PDF/DOCX resume upload to Supabase Storage with per-user RLS; deterministic skill, experience, title, and eligibility scoring with optional Gemini interview prep.
- **Saved Jobs, Applications & Interviews:** Persistent bookmarks, status tracking (`saved → applied → screening → interview → offer`), interview scheduling, checklists, and personal notes.
- **Native Admin Control Center:** 21 role-gated native sections covering Overview, Jobs Moderation, Job Sources, Live Scraping & Logs, Automation, Users, Roles, Support Tickets, Matchy AI, Notifications, Companies, Releases, Security, Audit Logs, and Settings.
- **Safe Hybrid Updates:** Compatible JS/TS changes ship via Expo OTA after `@expo/fingerprint` `runtimeVersion` verification; native changes ship as signed APKs with strictly monotonic `versionCode` via GitHub Releases and in-app update prompts.

### Backend & Discovery (`backend/`)
- **`jobDiscovery` Pipeline (`backend/src/services/jobDiscovery/`):**
  - Ported from authorized `AlloteMeTech` reference logic (`atsMatcher.ts`, `directApplyExtractor.ts`, `logoFinder.ts`) with MatchVerse-native `companyContactExtractor.ts` and side-by-side parity tests (`jobDiscoveryParity.test.ts`, **35/35** exact match).
  - Supports 8 core ATS providers (`greenhouse`, `ashby`, `lever`, `workable`, `smartrecruiters`, `workday`, `recruitee`, `rippling`) plus expanded MatchVerse adapters.
- **5-Tier Application Channel Priority (`resolveApplicationChannel`):**
  1. Verified official company / ATS vacancy URL → **`Apply Now`**
  2. Verified exact canonical LinkedIn job URL (`https://www.linkedin.com/jobs/view/<id>`) → **`Apply Now`**
  3. Verified recruitment email (blocks `support@`, `billing@`, `info@`, `noreply@`, aggregators) → **`Email Apply`**
  4. Verified recruitment phone (HR/recruitment context only) → **`Contact HR`**
  5. Otherwise → recoverable **`draft`** queue (excluded from public feeds in both Supabase `.eq('apply_url_kind', 'direct')` and Firestore `j.apply_url_kind === 'direct'`).
- **Auto Logo Finder & Company Profile Research:**
  - Multi-stage logo discovery (`autoLogoFinder.ts`) with `rejectSvgForMobile: true` for React Native Android `<Image>` compatibility, plus admin start/status/stop endpoints (`GET /api/v1/admin/logos/status`, `POST /api/v1/admin/logos/start`, `POST /api/v1/admin/logos/stop`).
  - Checkpointed company research (`researchCompanyProfiles.ts`) using Wikidata SPARQL + official website `Organization` JSON-LD + embedded ATS discovery — zero speculative domain guessing.
- **LinkedIn Integration:** Preserves MatchVerse's native authorization-gated adapter (`checkLinkedInAuthorization()`). Live collection remains disabled until written-permission flags are configured.
- **Firebase Reliability Layer (`0031_firestore_reliability.sql`):**
  - Shared distributed quota ledger (`public.firestore_quota_daily`, `reserve_firestore_quota` RPC) enforcing Spark free-tier soft caps (`18,000` writes/day total):
    - `migration`: **`8,100`** | `ingestion`: **`3,600`** | `enrichment`: **`2,700`** | `discovery`: **`1,800`** | `url_resolution`: **`1,800`**
  - Durable spill queue (`public.firestore_spill_queue`) with atomic claim/ack/retry/dead-letter handling (`drainFirestoreSpillQueue.ts`).
- **Live Terminal Logging & SSE Stream:** `GET /api/v1/admin/scans/logs` and `/api/v1/admin/scans/logs/stream` emit sanitized `[HH:mm:ss] [Source] [scan:id]` progress logs.
- **Security:** Supabase JWT + live RBAC, Helmet, strict CORS, rate limiting, encrypted credential vault, redacted logs. Monetization flags remain off by default (`MONETIZATION_ENABLED=false`, `PAYMENT_MODE=test`).

### Web Admin Dashboard (`admin/`)
- Built with **React 19 + Vite + TypeScript**.
- Includes **Auto Logo Finder** card (`AutoLogoFinderCard.tsx` with live polling, batch/max configuration, Start/Resume/Stop controls, and logo previews), **Firebase Discovery & Quota Status** card (`FirestoreStatusCard.tsx`), Live Terminal Scraping Logs, source registry, job moderation, users, support, Matchy AI settings, and audit logs.

---

## Live Production Snapshot (2026-12-29)

| Metric | Value |
| --- | --- |
| **Published jobs (Supabase est.)** | **~44,393** |
| **Recoverable draft jobs** | **5,727** (`5,381 / 5,381` unresolved aggregator rows moved to `draft`) |
| **Public feed check (7 sources)** | **35 / 35** direct (`0` `Unavailable`) |
| **Companies with logos** | **2,644 / 4,527** (**58.4%**; `2,187` via `jobDiscovery` / `allotemetech:*`) |
| **Cached / persisted ATS boards** | **220** cached (`192` persisted on Supabase `companies`) |
| **Firestore migration progress** | **22,780** migrated (`17,916` remaining · `8,100`/day cap) |
| **Durable spill queue** | `done: 50`, `pending: 255` (`305 / 305` local items migrated & replayed) |
| **Quota ledger (`2026-12-29` PT)** | `8,350 / 18,000` writes (`migration`: `8,100`, `enrichment`: `200`, `discovery`: `50`) |

---

## Scheduled GitHub Actions Workflows

| Workflow | Schedule / Trigger | Purpose |
| --- | --- | --- |
| [`.github/workflows/firestore-migration.yml`](.github/workflows/firestore-migration.yml) | Daily `08:15 UTC` | Quota-bounded Supabase → Firestore migration (`max_writes: 8100`, preserves all 8 direct-URL/verification fields) |
| [`.github/workflows/company-enrichment.yml`](.github/workflows/company-enrichment.yml) | Daily `08:45 UTC` | Firestore enrichment + Supabase `researchCompanyProfiles.ts` & `backfillCompanyLogos.ts` |
| [`.github/workflows/url-resolution.yml`](.github/workflows/url-resolution.yml) | Daily `09:15 UTC` | Spill queue replay + Firestore & Supabase aggregator-to-direct URL resolution |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | Manual (`workflow_dispatch`) | **MatchVerse Hybrid Release** (`ota`, `apk`, `apk-validate`, `register-existing`) with fingerprint check & monotonic `versionCode` |

---

## Repository Structure

```text
.
├── .github/workflows/   # Automated migration, enrichment, URL resolution & Hybrid Release
├── MatchVerse/          # Expo / React Native Android app & Supabase SQL migrations
├── backend/             # Express + TypeScript API, jobDiscovery, ingestion & tests
├── admin/               # Vite + React 19 web admin dashboard
├── docs/screenshots/    # UI showcase visuals used in this README
├── releases/            # Legacy internal QA APK archive
├── render.yaml          # Render Blueprint for backend API & static admin dashboard
├── compose.yaml         # Docker Compose template for local/self-hosted stack
└── Caddyfile.example    # Reverse proxy template for HTTPS production hosting
```

---

## Local Development

### Prerequisites
- Node.js 20+ (22 recommended)
- A Supabase project with migrations from `MatchVerse/supabase/migrations/` applied (including `0031_firestore_reliability.sql`)
- Optional: Firebase project credentials for Firestore migration/reliability

### 1. Backend API & Worker
```bash
cd backend
npm install
# Configure backend/.env (SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY, etc.)
npm run build
npm test          # 212/212 tests passing (set TEMP/TMP to a writable drive if C: is full)
npm run start     # Runs Express API (default port 5000)
```

### 2. Web Admin Dashboard
```bash
cd admin
npm install
# Configure admin/.env (VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, VITE_API_BASE_URL)
npm run dev       # http://localhost:5173
npm run build     # Production build check (tsc -b && vite build)
```

### 3. Android Mobile App
```bash
cd MatchVerse
npm install
# Configure MatchVerse/.env (EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
npx tsc --noEmit
npm start         # Expo dev server
```

---

## Verification Status

| Component | Check | Result |
| --- | --- | --- |
| Backend | `npm run build` (`tsc -p tsconfig.json`) | **PASS** (`0` errors) |
| Backend | `npm test` | **212 / 212 PASS** (`0` failed, `0` skipped) |
| `jobDiscovery` Parity | Original JS vs. ported TS | **35 / 35 EXACT MATCH** (`0` diffs) |
| Web Admin | `npm run build` (`tsc -b && vite build`) | **PASS** (`1,684` modules, `0` errors) |
| Mobile App | `npx tsc --noEmit` | **PASS** (`0` errors) |
| Release Safety Scripts | `node --test scripts/*.test.mjs` | **16 / 16 PASS** |
| Live Public API | 7-source direct-only check | **35 / 35 direct** (`0` `Unavailable`) |
| Render Backend | `GET /health` | **`status: "ok"`** (`9023f9c4`) |
| Render Admin | `GET https://matchverse-admin.onrender.com/` | **`HTTP 200`** |

---

## Production Deployment (Render)

- **Backend API (`matchverse-ai-android.onrender.com`):** Render Native Node.js Web Service (`rootDir: backend`, free tier, `autoDeploy: true` from `origin/main`).
  - Build: `NODE_OPTIONS="--max-old-space-size=1024" npm ci --no-audit --no-fund && NODE_OPTIONS="--max-old-space-size=1024" npm run build`
  - Start: `NODE_OPTIONS="--max-old-space-size=384" node dist/server.js`
  - Keep `PAYMENT_MODE=test` and `MONETIZATION_ENABLED=false`; include `https://matchverse-admin.onrender.com` in `CORS_ORIGINS`.
- **Web Admin (`matchverse-admin.onrender.com`):** Render Static Site (`rootDir: admin`, `staticPublishPath: dist`, SPA rewrite `/* → /index.html`, `autoDeploy: true` from `origin/main`).
  - Public env vars only: `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.

---

## Known Limitations & Remaining External Steps
- **Remaining Firestore migration:** `17,916` jobs remain (~3 daily runs at `8,100`/day Spark soft cap). Keep `JOB_CATALOG_PROVIDER=supabase` until full parity is verified.
- **Remaining company logos:** `1,883 / 4,527` companies still await logo discovery (runnable from the Admin **Auto Logo Finder** card or scheduled `company-enrichment.yml`).
- **Live LinkedIn collection:** Remains gated by `checkLinkedInAuthorization()` until explicit written-permission env vars (`LINKEDIN_WRITTEN_PERMISSION_VERIFIED=true`, `LINKEDIN_ALLOWED_SCOPE`) are configured.
- **GitHub Actions Firebase secret:** Update `FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_PROJECT_ID` in GitHub Repository Secrets if a workflow reports HTTP `403`.
- **Next Android release:** Trigger **MatchVerse Hybrid Release** (`mode: ota` or `mode: apk`, `tag: v1.0.23`, monotonic `versionCode >= 39`) after physical-device smoke testing.

---

## Security & Attribution Notes
- `.env` files, API keys, service-role keys, `google-services.json`, keystores, and logs are excluded via `.gitignore`. Never commit secrets or personal credentials.
- Portions of `backend/src/services/jobDiscovery/` (`atsMatcher.ts`, `directApplyExtractor.ts`, `logoFinder.ts`) are ported from [`shivam222343/AlloteMeTech`](https://github.com/shivam222343/AlloteMeTech) with owner permission confirmed; its bundled CSV dataset is excluded.
- Contact: [`matchverseai.support@gmail.com`](mailto:matchverseai.support@gmail.com)

## Google Play Store Preparation (AAB)

- **Separate Workflow:** [`.github/workflows/play-store-aab.yml`](.github/workflows/play-store-aab.yml) builds and verifies a signed **Android App Bundle (`.aab`)** via `:app:bundleRelease` and uploads it as a GitHub Actions artifact (`retention-days: 30`). It **never** auto-publishes to Google Play or activates GitHub APK releases.
- **Distribution Separation (`EXPO_PUBLIC_DISTRIBUTION`):**
  - `github` (default): preserves `REQUEST_INSTALL_PACKAGES` and in-app GitHub APK updates.
  - `play_store`: strips `REQUEST_INSTALL_PACKAGES` in [`MatchVerse/app.config.js`](MatchVerse/app.config.js) and disables external APK self-updates in [`UpdateCard.tsx`](MatchVerse/src/components/mv/UpdateCard.tsx).
- **Signing & Version Safety:** Uses `PLAY_UPLOAD_KEYSTORE_*` secrets when configured (falling back to `ANDROID_KEYSTORE_*`), strictly rejects debug certificates, preserves package ID `ai.matchverse.careers`, and enforces a monotonic `versionCode` exceeding both GitHub releases and `min_play_version_code`.
- **Compliance & Manual Play Console Checklist:**
  - Verify target SDK, 64-bit ABIs, and 16 KB page-size alignment in Play Console pre-launch reports.
  - Keep non-compliant digital payment flows disabled (`MONETIZATION_ENABLED=false`).
  - Complete Play Console Data Safety, Privacy Policy URL, and Account Deletion disclosures (in-app account deletion routes are active in `candidate` router).
  - Verify Firebase push notifications, Google Sign-In SHA-1/SHA-256 fingerprints, and email OTP template (`{{ .Token }}`) in Supabase Dashboard before submitting.
