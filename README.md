# MatchVerse AI

<p align="center">
  <img src="docs/screenshots/hero-banner.jpg" alt="MatchVerse AI Hero Banner" width="100%" />
</p>

**MatchVerse AI** is an AI-powered job discovery, explainable resume matching, application tracking, and career administration platform built with **Expo / React Native (Android)**, **Express + TypeScript**, **Vite + React Admin Dashboard**, **Supabase (Postgres, Auth, Storage, Realtime)**, and **Firebase Firestore** (quota-aware reliability & migration).

> **Production URLs:**
> - **Backend API:** `https://matchverse-ai-android.onrender.com` (health: `/health`)
> - **Admin Dashboard:** `https://matchverse-admin.onrender.com`
> - **Internal QA APK:** [`releases/MatchVerse-0034-arm64-internal.apk`](releases/MatchVerse-0034-arm64-internal.apk) (28.55 MB · `ai.matchverse.careers` · ARM64 internal test build)

---

## Android App Preview

| Jobs & Explainable AI Matching | Resume Parsing & Candidate Profile |
| :---: | :---: |
| ![MatchVerse Android Jobs and AI Matching](docs/screenshots/mobile-jobs-matching.jpg) | ![MatchVerse Android Resume and Profile](docs/screenshots/resume-profile.jpg) |

---

## Key Features

### Mobile App (`MatchVerse/`)
- **Jobs & Hiring Explorer:** Search, sort, category chips (All Jobs, Latest Hiring, Freshers, Internships, Experienced, Remote, Campus, Off-Campus, Companies, Saved Jobs), location & company filters, salary labels, and pagination backed by live Supabase listings.
- **Explainable AI Matching:** Upload PDF/DOCX resumes to private Supabase Storage with per-user RLS. Deterministic skill, experience, title, and eligibility scoring with improvement tips and optional Gemini-powered interview prep.
- **Saved Jobs, Applications & Interviews:** Persistent bookmarks, explicit status tracking (`saved → applied → screening → interview → offer`), interview scheduling with local date/time pickers, checklists, and personal notes.
- **Native Admin Control Center:** 21 role-gated native sections inside the Android app covering Overview, Reports, System Health, Jobs Moderation, Job Sources, Live Scraping (with terminal logs & rejection reasons), Automation, Users, Roles & Permissions, Support Tickets, Matchy AI, Notifications, Companies & Content, Promotions, APK Drafts, Test Payments, Subscriptions, Coupons, Security, Audit Logs, and Settings.
- **Unified Design System:** Clean white, navy (`#0F172A`), blue (`#2563EB`), and teal (`#14B8A6`) theme with accessible placeholder contrast and responsive layouts.
- **Support:** Official contact [`matchverseai.support@gmail.com`](mailto:matchverseai.support@gmail.com) with in-app support tickets and administrator replies.

### Backend & Ingestion Worker (`backend/`)
- **Direct Application URL & 5-Tier Contact Resolver (`backend/src/services/jobDiscovery/`):**
  - Resolves and verifies applications in strict priority order: **Official company/ATS vacancy URL** → **Verified exact canonical LinkedIn job URL** → **Verified recruitment email (`Email Apply`)** → **Verified recruitment phone (`Contact HR`)** → **Recoverable `draft` queue** (never exposed in public feeds).
  - Unresolved jobs are strictly filtered out of both Supabase (`.eq('apply_url_kind', 'direct')`) and Firestore (`j.apply_url_kind === 'direct'`) public job feeds.
  - **Live production snapshot:** ~**44,393** published jobs, **5,727** recoverable drafts, **4,527** companies (**2,644 / 58.4%** with logos), and **220** cached/discovered ATS boards (`greenhouse`, `ashby`, `lever`, `workable`, `smartrecruiters`, `recruitee`, `rippling`, `workday`).
  - **Firebase reliability (`0031_firestore_reliability.sql`):** Shared distributed quota ledger (`public.firestore_quota_daily`, Spark 18k/day soft cap split: `8,100` migration / `3,600` ingestion / `2,700` enrichment / `1,800` discovery / `1,800` URL resolution) and durable spill queue (`public.firestore_spill_queue`).
  - **Auto Logo Finder Admin UI (`admin/src/AutoLogoFinderCard.tsx`):** Live polling, batch/max configuration, Start/Resume/Stop controls, progress counters, and verified logo previews (`/api/v1/admin/logos/status|start|stop`).
  - Restricted/partner-only platforms (LinkedIn live scraping, HireDoor scraping, etc.) remain gated behind explicit authorization flags — never bypassed.
- **Structured Live Terminal Logging & SSE Stream:**
  - Every scan emits sanitized `[HH:mm:ss] [Source] [scan:id]` logs covering auth mode, pages, fetched, inserted, updated, duplicates, rejected counts with explicit `rejectionReasons`, expired jobs, errors, and duration.
  - Endpoints: `GET /api/v1/admin/scans/logs` (ring buffer) and `GET /api/v1/admin/scans/logs/stream` (Server-Sent Events with heartbeat).
- **Rich Filter APIs:**
  - `GET /api/v1/recruitment/jobs`: supports `q`, `location`, `company`, `source`, `companyId`, `workMode` (`remote`/`hybrid`/`onsite`), `experience` (`fresher`/`intern`/`experienced`), `employmentType`, `driveType` (`campus`/`off-campus`), `skill`, `postedWithinDays`, `hasSalary`, and `sort`.
  - Admin endpoints (`/jobs`, `/users`, `/support`, `/events`) support status, role, source, company, priority, action, date range, search, and pagination.
- **Security & Isolation:** Supabase JWT verification + live role & scope RBAC, Helmet, strict CORS, rate limiting, encrypted credential vault, and redacted logs. All monetization flags default to **OFF** (`MONETIZATION_ENABLED=false`, `PAYMENT_MODE=test`).

### Web Admin Dashboard (`admin/`)
- Built with **React 19 + Vite + TypeScript**.
- Dedicated **Live Terminal Scraping Logs** console, source registry KPIs, scan control/schedule/retry, job moderation, user management, support tickets, Matchy AI knowledge settings, promotions, billing prep (disabled), and audit logs.

---

## Repository Structure

```text
.
├── MatchVerse/          # Expo / React Native Android app & Supabase migrations
├── backend/             # Express + TypeScript API, ingestion worker, matching & tests
├── admin/               # Vite + React web admin dashboard
├── docs/screenshots/    # Professional UI showcase visuals used in this README
├── releases/            # Internal QA Android APK (MatchVerse-0034-arm64-internal.apk)
├── compose.yaml         # Docker Compose template for API, worker, and admin
└── Caddyfile.example    # Reverse proxy template for HTTPS production hosting
```

---

## Local Development

### Prerequisites
- Node.js 20+
- A Supabase project (apply migrations from `MatchVerse/supabase/migrations/`)

### 1. Backend API & Worker
```bash
cd backend
npm install
# Configure backend/.env (SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY, etc.)
npm run build
npm test          # 212/212 tests passing
npm run start     # Runs Express API (default port 5000)
```

### 2. Web Admin Dashboard
```bash
cd admin
npm install
# Configure admin/.env (VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, VITE_API_BASE_URL)
npm run dev       # http://localhost:5173
npm run build     # Production build check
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
| Backend | `npm run build` | PASS |
| Backend | `npm test` | **62/62 PASS** |
| Live Zero-Key Ingestion | 7 public API/RSS sources | **0 rejected, 0 errors (1,686 published jobs)** |
| Web Admin | `npm run build` (`tsc -b && vite build`) | **PASS** (1,682 modules) |
| Mobile App | `npx tsc --noEmit` | **PASS** (0 errors) |
| APK | `releases/MatchVerse-0034-arm64-internal.apk` | Internal test-signed ARM64 (28.55 MB) |

---

## Production Deployment (Render)

- **Backend API (`matchverse-ai-android.onrender.com`):** Render Native Node.js Web Service (`rootDir: backend`, free tier, `autoDeploy: true` from `origin/main`).
  - Build command: `NODE_OPTIONS="--max-old-space-size=1024" npm ci --no-audit --no-fund && NODE_OPTIONS="--max-old-space-size=1024" npm run build` (`1024 MB` build heap prevents `tsc` OOM with Zod 4 types).
  - Start command: `NODE_OPTIONS="--max-old-space-size=384" node dist/server.js` (`384 MB` runtime heap for free-tier 512 MB RAM).
  - Set `CORS_ORIGINS` to include `https://matchverse-admin.onrender.com`. Keep `PAYMENT_MODE=test` and `MONETIZATION_ENABLED=false`.
- **Web Admin (`matchverse-admin.onrender.com`):** Render Static Site (`rootDir: admin`, `buildCommand: npm ci --no-audit --no-fund && npm run build`, `staticPublishPath: dist`, SPA rewrite `/* → /index.html`, `autoDeploy: true` from `origin/main`).
  - Public env vars only: `VITE_API_BASE_URL=https://matchverse-ai-android.onrender.com`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (never expose service-role or release tokens).
  - Security/cache headers are declared in [`render.yaml`](render.yaml) (and mirrored in `admin/nginx.conf` for Docker/local).
- **Supabase Auth Magic Link / Email OTP Setup:** Configure custom SMTP under *Supabase Dashboard → Authentication → SMTP Settings* (backend `.env` SMTP is only for backend worker emails, not Supabase Auth), and add `https://matchverse-admin.onrender.com` to *Authentication → URL Configuration → Redirect URLs*.

---

## Security Notes
- `.env` files, API keys, service-role keys, `google-services.json`, TLS certificates, keystores, and logs are **strictly excluded** via `.gitignore`.
- Never commit secrets or personal credentials.
- Contact: [`matchverseai.support@gmail.com`](mailto:matchverseai.support@gmail.com)
