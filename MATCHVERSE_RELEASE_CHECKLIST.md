# MatchVerse release checklist
See artifacts/REPORT-0018.md for Firebase registration and release gates.

## Checkpoint 0018 release gates
- [x] Verified the initial administrator against the confirmed Supabase Auth account and promoted its matching profile. Repeat admin login with the owner before launch. No passwords or tokens belong in this file.
- [x] Confirmed the Supabase Google provider redirects to Google. The mobile client uses PKCE and SecureStore.
- [ ] Allow the exact matchverse://auth return URI in the linked Supabase project. Verify Google consent and cancellation, cold and warm Android returns, email signup code, expiry, recovery and session revocation. Configure the email template for signup codes if required. Supabase Auth and application SMTP have separate delivery settings.
- [ ] Configure a verified HTTPS EXPO_PUBLIC_API_BASE_URL before the production rebuild. Keep the private API keys on the server. Run API and worker as separate services from compose.yaml. Restrict CORS to the approved admin site. Check worker logs for scan.complete and scan.verification, monitor overdue scans and delivery retries. Confirm a three-hour scheduled run without the dashboard open.
- [ ] Review AI billing before enabling inference. Use ENABLE_GEMINI=true only with an approved budget. Replace the exposed Groq key through the provider console and store the replacement server-side. Test a nonpersonal prompt and check provider cooldown before using resume data.
- [ ] Gmail delivery remains unconfigured until the App Password is installed and the admin verification succeeds. Validate tickets, alerts and reminder delivery in a controlled inbox. Configure FCM and Expo project credentials and test notifications after force closing and restarting on a physical device.
- [ ] Verify all authenticated workflows on Android, including reconnection and cancelled or expired OAuth returns. Review admin write actions in staging. Production signing and deployment require separate approval.

The upstream ai-job-search project was reviewed for its preference-based scoring and deadline sweep. MatchVerse keeps an independent TypeScript implementation. No upstream source was copied. See https://github.com/ai-job-search-dev/ai-job-search#license .


## Verified locally and on linked MatchVerse
- [x] Only migration 0007 applied. SQL rollback test covers owner access, denied moderation and cross-account writes, private replies, opt-in email queue and duplicate reply prevention.
- [x] Two temporary accounts tested sign-in, forbidden admin, uploaded resume isolation, matching, saved jobs, applications, interview controls and notification Realtime. Both accounts cleaned up.
- [x] Admin build and two smoke scripts, backend build and 29 tests, mobile TypeScript and lint with zero warnings.
- [x] Local independent scan worker enabled every three hours. Check worker health after host restart.
- [x] Server SMTP_USER and SMTP_FROM configured as matchverseai.support@gmail.com. SMTP_PASS empty. No delivery enabled.

## Before production
- [ ] Revoke exposed Groq key. Put replacement GROQ_API_KEY and Gmail App Password (SMTP_PASS) only in backend secret storage. Keep service credentials out of EXPO_PUBLIC variables. Verify Gmail in admin over TLS. Enable SMTP_ENABLED and ENABLE_EMAIL_WORKER only after consent and controlled inbox tests. Check queue retries and review uncertain deliveries before resending.
- [ ] Confirm quota and billing before enabling ENABLE_GEMINI or ENABLE_GROQ. Test opt-in resume inference, answer grounding and fallback. AI_PROVIDER_ORDER defaults to gemini,groq.
- [ ] Verify OTP and password reset with controlled email accounts. Supabase Auth mail is configured separately from Nodemailer.
- [ ] Obtain partner permissions before activating restricted sources. Test approved employer Chromium login and expiry. Recheck official URL verification, moderation and scheduler recovery.
- [ ] Configure production HTTPS EXPO_PUBLIC_API_BASE_URL and allowed admin origins. Run backend and standalone worker under process supervision. Keep push delivery off until Firebase and Expo credentials and notification preferences are verified. Enable ENABLE_PUSH_WORKER in worker only. Check Expo receipts and stale queued notifications before rollout.
- [ ] On physical Android, test all 37 screens, cold start, sign-in, deep links, resume upload, saving, application tracking, interviews, Help Center replies, offline recovery and foreground/background/killed-state pushes. Verify no duplicate alerts.
- [ ] Confirm package ID, version code and release credentials. Obtain signing approval before using EAS production and production-apk profiles. Confirm costs and deployment approval separately. Verify release certificate against expected fingerprint and run internal track tests. ARM64 test files use debug signing.
- [ ] Keep previous app and worker artifacts available for rollback. Disable failed delivery workers first. Preserve additive database changes and user data. Obtain separate approval before any destructive rollback.

## Checkpoint 0009 hosting handoff
- compose.yaml defines an API bound to loopback port 5000, a standalone Chromium worker and an admin static site bound to loopback port 8080. YAML parsed locally. Docker was unavailable for image tests.
- Set VITE_API_BASE_URL and VITE_SUPABASE_URL to public HTTPS origins and VITE_SUPABASE_PUBLISHABLE_KEY to the public project key in the build environment. Supply backend/.env privately with CORS_ORIGINS restricted to approved admin origins. EXTERNAL_WORKER=true is set by Compose for the API. Keep only one worker active during cutover.
- Terminate TLS upstream, check /health and worker progress, and keep admin credentials out of images. Test Chromium sandbox compatibility before using approved portals. Manual browser sessions need private persistent storage at /home/node/.matchverse/sessions on the worker.
- Mobile configuration uses EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY and EXPO_PUBLIC_API_BASE_URL. The current test build lacks a public backend URL. Rebuild with that URL for live device API testing.
