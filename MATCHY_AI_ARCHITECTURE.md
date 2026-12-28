# Matchy AI Architecture

Version: `2026-12-28.1`

Matchy AI is the context-aware MatchVerse Support and Career Assistant. It strictly preserves the existing Matchy chat UI while upgrading backend intelligence, knowledge retrieval, live data access, conversation memory, dynamic follow-ups, customer support escalation, and admin controls.

## Components

| Layer | Path | Purpose |
|---|---|---|
| Knowledge Base & Hybrid RAG | `backend/src/services/matchy/knowledgeBase.ts` | Versioned core MatchVerse KB (`CORE_KNOWLEDGE_BASE`) + lexical/keyword/category retrieval merged with DB `matchy_knowledge` overrides |
| Tool Registry | `backend/src/services/matchy/tools.ts` | Permission-controlled read-only/draft-only tools backed by Supabase, `matchingEngine`, `fxRates`, and `companyBrand` |
| AI Orchestrator | `backend/src/services/matchy/orchestrator.ts` | Multilingual detection (EN/HI/Hinglish/MR), multi-turn filter & ordinal memory, tool planning, grounded Gemini→Groq synthesis, dynamic follow-ups, analytics ring buffer |
| HTTP Routes | `backend/src/routes/matchy.ts` | Candidate chat (`POST /api/v1/candidate/matchy`), explicit-confirmation ticket creation (`POST /ticket`), and Admin Intelligence APIs (`/api/v1/admin/intelligence/*`) |
| Mobile Client | `MatchVerse/src/app/matchy.tsx` | Same UI shell/colors/typography; sends bounded `history` + `context`, renders dynamic `followUps` and inline `ticketDraft` confirmation |
| Admin UI | `admin/src/Intelligence.tsx` | Same `mv-billing`/`card` theme; AI enable/kill switch, system prompt, support email, tool permissions, KB sync, privacy-safe analytics, evaluation runner |
| DB Migration | `MatchVerse/supabase/migrations/0027_matchy_intelligence.sql` | Additive/idempotent migration adding `matchy_config`, `matchy_analytics`, and KB metadata columns (backend gracefully falls back if not yet applied) |

## Centralized Tool Registry

All tools are **read-only by default** (`public_read` / `user_read`) or `draft_only`. Ticket creation requires explicit user confirmation via `POST /api/v1/candidate/matchy/ticket` with idempotency `request_key` deduplication.

| Tool | Permission | Data Source |
|---|---|---|
| `get_catalog_stats` | `public_read` | `jobs` (published count), `companies` (unique count), `job_sources`, `loadFxRates` |
| `search_jobs` | `public_read` | `jobs` with bounded filters (`q`, `company`, `location`, `remote`, `internship`, `fresher`, `hasSalary`, max 8) + INR salary formatting |
| `get_company_info` | `public_read` | `resolveCompanyOverview` + active job count |
| `get_my_matches` | `user_read` | Authenticated user's `current_analysis`, `candidate_preferences`, `scoreJobMatch`, `eligible` |
| `get_my_applications` | `user_read` | `job_applications` scoped to `user_id` |
| `get_my_saved_jobs` | `user_read` | `saved_jobs` scoped to `user_id` |
| `get_my_subscription` | `user_read` | Billing mode env flags + `billing_subscriptions` scoped to `user_id` |
| `check_coupon` | `public_read` | `billing_items` (`kind = 'coupon'`) — exposes only active/expired status |
| `get_app_version_status` | `public_read` | `mv_app_releases` compared to `appVersionCode` |
| `get_my_support_tickets` | `user_read` | `support_tickets` + `support_replies` scoped to `user_id` |
| `get_support_contact` | `public_read` | `mv_public_config.support_email` (fallback `matchverseai.support@gmail.com`) |
| `draft_support_ticket` | `draft_only` | Returns structured preview (`category`, `subject`, `description`) — never inserts |

## Security & Privacy

- All personalized routes enforce authentication (`req.user.id`) and user-scoped Supabase RLS clients.
- Secret/PII blocking rejects messages containing passwords, OTPs, 6-digit codes, URLs, emails, API keys (`gsk_`, `AIza`, `sk-`).
- All retrieved job/company content is framed as untrusted data to mitigate prompt injection.
- Cloud AI synthesis requires explicit user opt-in (`cloud` toggle) and gracefully falls back to grounded local synthesis when disabled or unavailable.
- Analytics (`matchy_analytics` + bounded in-memory ring buffer) store only `topic`, `language`, `provider`, `tools_used`, `latency_ms`, `status`, and `escalated` — never raw user prompts or credentials.
- Admin emergency disable (`matchy_config.enabled = false`) immediately pauses Matchy responses.

## Knowledge Sources

Core knowledge covers only implemented MatchVerse features and verified contact details (`matchverseai.support@gmail.com`), including auth/OTP, account deletion & privacy, resume parsing, job filters, INR salary conversion & original currency preservation, Company Overview & logo fallbacks, AI matching & skill gaps, saved jobs & application tracker, Interview Prep, Razorpay billing & coupons, notifications/preferences, APK/OTA updates, support tickets, and common troubleshooting.

## Configuration

- Existing env vars reused: `AI_PROVIDER_ORDER`, `ENABLE_GEMINI`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `ENABLE_GROQ`, `GROQ_API_KEY`, `GROQ_MODEL`, `AI_REQUESTS_PER_MINUTE`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
- Admin runtime config persisted in `public.matchy_config` after running `0027_matchy_intelligence.sql`.

## Evaluation Tests

Run `node --import tsx --test tests/matchyUpgrade.test.ts` inside `backend/`. Tests verify hybrid KB retrieval, multilingual detection (EN/HI/Hinglish/MR), multi-turn filter & ordinal memory (`"Only remote ones"`, `"second company"`), secret/PII blocking, tool registry permissions, INR salary formatting, and dynamic follow-up generation.
