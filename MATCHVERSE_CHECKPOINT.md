# MatchVerse checkpoint 0022

## Release status
Internal QA only. No production backend, worker or admin deployment. No new verified production hosting targets were found. No API or admin HTTPS deployment URL to report. Supabase is live and migration 0009 was applied with authorization. No billing activation, Play submission or production signing. LinkedIn sign-in and restricted scrapers remain disabled.

## Mobile
- New public Jobs & Hiring tab joins Home, Matches, Applied and Profile. Search, sort, location, employer and hiring category filters, pagination and saved jobs use actual listings. Guests can open employer applications without uploading a resume. Official board checks remain in the ingestion and moderation paths. The active listings view excludes expired and duplicate application URLs. The initial host list missed some direct company domains and was corrected to include all currently verified employers.
- Home has six locally generated illustrations with two-second progression, swipe navigation, dots, pause and resume. A browser check captured slides 1 through 6 and back to 1 at two-second samples. Slide 4 stayed visible after a pause and direct selection. Accessibility selection attribute was not exposed by the web harness. See ui22/hero0.png through hero6.png and test219-22.log.
- Added signed-in greeting, profile checklist, unread bell, quick categories, recent jobs, saved and application counts, company activity and resume status. SkillVerse cross-promotion uses an external HTTPS link only. HEAD returned HTTP 200. No SkillVerse accounts or infrastructure accessed.
- Removed the generic score baseline and bonus for missing job skills. A current resume analysis with recognized skills is required for personalized matches, detail scores and matching alerts. Experience, title and explicit qualification checks are heuristic. Ambiguous degree equivalence, unstructured employment timelines and requirements in free text still need review. Matching is deterministic. Owner-only score snapshots are stored in Supabase and recalculated on refresh.
- Added Android PDF page OCR via bundled ML Kit Latin recognition (up to 12 pages) and local DOCX extraction, with existing server parsing and optional AI support. Native date and time dialogs, inline interview validation, separate general practice, edit and confirmed deletion were added. The native module compiled. No physical OCR, date picker or install results are claimed.
- Added admin controls for campaign scheduling, opt-out-aware announcements, job location and salary editing, and company industry/location updates. Existing status moderation and verified publication remain. Mobile admin link requires both admin role and EXPO_PUBLIC_ADMIN_URL. The API checks administrator role. Added latest hiring and follow-up preferences, in-app worker scheduling and mark-all-read across pages.

## Verification
- PASS backend and admin builds, 52 backend tests. Mobile TypeScript and lint passed after correcting ref types, dependencies and lint errors. See backend22.log, admin22.log, tests22.log, hero-lint22.log, hero-types22.log. The final hero-only lint check also exited 0.
- PASS live scan of 12 enabled sources from 126 registered. 1,780 fetched, 1,043 updated, 218 duplicates, 519 rejected URLs, zero inserts or scan errors. 1,197 ATS links revalidated, 1,195 live and two expired. Three-hour schedule enabled. Unattended recurrence not observed. See scan22.log.
- PASS catalog22-22.log. Public query returned 1,195 jobs. Latest 448, freshers 33, internships 56, experienced 540, remote 74. No campus, off-campus or pay-listed results in these queries. Company, location, keyword, pagination and URL checks passed. The screenshot fixture uses a six-job sample. Browser count is not total inventory.
- PASS temporary Supabase accounts on the linked database and local test API. Sign-in, six-digit signup and recovery codes generated via admin test API, replay denial, password change, persisted session and logout. Candidate admin denial HTTP 403, protected page cleared. Temporary accounts cleaned. Google initiation HTTP 302. See run22.log and per-test *-22.log.
- PASS private Storage, upload, parsing, two-account isolation, matching, cache isolation, bookmark and duplicate application behavior, interview create/update/delete, personal results, Realtime deduplication and support ticket isolation. Fresh candidate produced zero pre-analysis scores. Running mobile matching code against live Supabase with a temporary test profile yielded 402 eligible jobs and 20 distinct scores. Reset cleared the snapshot. See matching22.log, activity-live-22.log and supabase-flow-22.log.
- PASS Gemini HTTP 200, 10 interview questions, one request and a cache hit. PDF/DOCX parser tests passed. 1,000 local scoring passes took 24 ms. No paid service enabled.
- PASS initial admin role read, admin read endpoints via loopback test identity, content and audit reads, role denial and anonymous restrictions. Rollback-only discovery-smoke.sql checked scheduling, RLS permissions and announcement recipient counts. No test announcement committed. Admin owner interactive login and production mutations unverified.
- PASS Firebase HTTP 200 validate-only and one matching Android client. No enabled devices or ADB device. This does not prove push delivery. No physical screenshots accompanied the current attachment. UI-COVERAGE-0022.md and MatchVerse-UI-0022.html list 38 isolated browser views with 75 decoded before/after captures. Earlier captures are from 0020. Full physical, offline and every-button acceptance remain pending.

## Required actions
- Supply the production HTTPS API, worker and admin hosting targets and approved domains. Configure CORS, VITE_API_BASE_URL, EXPO_PUBLIC_API_BASE_URL and EXPO_PUBLIC_ADMIN_URL before production builds. Verify TLS, logs, rate limits, app connectivity and rollback in staging. Local API test identities are not production credentials.
- Configure secure custom SMTP in Supabase and backend, apply the prepared email templates, rotate exposed credentials and complete inbox, Google consent and native callback tests. Groq remains unconfigured. Link the EAS project and configure FCM V1 push credentials, enable the worker and verify reminders and notification deep links on hardware.
- Existing API-dependent functionality including remote AI is unavailable in this internal Android build without a configured public API URL. Direct Supabase and device code are independent of that URL. Do not publish before physical QA and approved production signing.
- Rollback by restoring previous app and server versions together. Keep 0009 additive tables and RLS intact. Disable promotional content via the admin UI if needed. Preserve application data, access controls and authentication redirects. Recheck expired jobs against their official boards before any manual changes.

## Android builds
- D:/Matchverse ai/artifacts/MatchVerse-0022-arm64-internal.apk (29,759,719 bytes). Test-signed ARM64 APK, version code 2. Package ai.matchverse.careers, v2 signature verified, same certificate as 0021. Native MatchTools class marker present.
- D:/Matchverse ai/artifacts/MatchVerse-0022-unsigned.aab (96,261,967 bytes). Manifest and React Native libraries confirmed for arm64-v8a, armeabi-v7a, x86 and x86_64. Unsigned for preparation only.
- Both SHA-256 checks passed. Six hero images in each archive matched the original PNGs after decoding. No matching configured private backend secrets or private-key markers in 1,349 APK and 1,506 AAB archive entries.
- Local build logs D:/MVBuild-287ff4/app/apk22.log and aab22.log. No APK installation, native launch, Play upload or production signing.

333D5DF12C46B315224A504A691A141B736B8353136F29EBE94D7938EB954876  MatchVerse-0022-arm64-internal.apk
5F9C5AD7596E5A55846E3DEA0EF9C7566888E16B07C1E2C398E6E0F00309F923  MatchVerse-0022-unsigned.aab

## Previous checkpoint 0021

24 December 2026. Authentication changes applied to linked Supabase. Internal ARM64 APK built. Physical acceptance and custom email delivery pending. Monetization confirmed off. LinkedIn disabled.

## Diagnosis and live changes
- The app requested matchverse://auth but the allowlist had a misspelled entry and a different callback path. The fallback was http://localhost:3000. Deployed matchverse://auth as Site URL and allowlisted matchverse://auth, matchverse://auth/callback and matchverse://forgot-password. Preserved Google provider settings, PKCE and required confirmations. Supabase config push applied four properties and subsequent diff showed zero declared differences.
- The initial administrator account exists, has confirmed email and Google identity, and has no password set. No password or login identity was changed for that account. Use Google or complete Forgot password with a verified recovery link on the requesting phone to set a password.
- Six-digit OTP, ten-minute expiry and 60-second resend interval. Default provider limit matches two emails per hour across the project. Supabase rejected custom templates with HTTP 400 because this free project uses the built-in mailer. Backend SMTP password is also missing. No paid upgrades or new secrets.
- Prepared confirmation, recovery and sign-in HTML under MatchVerse/supabase/templates. Set up custom SMTP in Supabase Authentication using a verified sender and secure credentials. Publish each matching template including {{ .Token }} in the Supabase email editor. Test delivery and resend against a controlled inbox. Until then emails may contain links only. Use the same phone and app installation that requested the email. See [Supabase rate limits](https://supabase.com/docs/guides/auth/rate-limits) and [SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp).

## Evidence
- PASS 49 backend tests in artifacts/tests21.log. Live temporary Supabase account in artifacts/recovery21.log verified six-digit signup and recovery OTPs generated by the administrative test API without sending mail. Verified password change, rejection of old password and replay, new login, session restoration with in-memory persistence, local logout, revoked refresh token and temporary account cleanup.
- PASS Google initiation HTTP 302 to Google in artifacts/ready21.log. Full Google consent and callback remain unverified. No ADB device attached. Test both cold and warm callback, signup, password login, resend, recovery, restart and logout on device. Android autofill hints and paste are implemented. Email autofill availability depends on the device.
- PASS isolated Chromium UI fixture for countdown, expiry and six-cell recovery paste in artifacts/ui21.log. SecureStore adapter fixture tested legacy reads, interrupted refresh and deletion. No new plaintext storage fallback. Mobile type check passed. Full lint found one unused constant which was removed and the file passed lint with zero warnings.
- PASS D:/Matchverse ai/artifacts/MatchVerse-0021-arm64-internal.apk. 23442379 bytes, package ai.matchverse.careers version 1.0.0 (1). Signature v2 matches the 0020 test certificate, manifest contains matchverse scheme. SHA256SUMS-0021.txt. Build log D:/MVBuild-287ff4/app/apk21.log. No production signing, Play upload or unrelated service deployment. Existing missing production backend URL and EAS setup remain separate release blockers.
- For rollback preserve the current redirect allowlist. Do not use the old eight-digit app with six-digit server settings. Coordinate any rollback of app and OTP length together. Never restore the localhost redirect or weaken confirmation or RLS.

## Previous checkpoint 0020

23 December 2026. Release decision BLOCKED. No hosting changes, production signing, Play submission or data reset. No new migrations. Monetization remains disabled. No payment processing or paywalls.

## Architecture and security
- Expo React Native uses Supabase Auth, private Storage and Realtime. Protected backend calls require HTTPS in release. Express verifies bearer identity and admin role. Vite admin is served separately. Compose describes API, independent worker and admin behind host reverse proxy.
- PASS backend and admin builds, mobile TypeScript and ESLint. 47 backend tests passed. Evidence in artifacts/backend20.log, admin20.log, suite20.txt, tests20.log. Exit 0 indicates success. Mobile checks produced no diagnostics.
- Fixed backend error responses leaking raw exceptions. CORS now rejects disallowed origins with 403 and filters non-HTTPS origins in production. Moved API rate checks before body parsing. Local regression covered 120 requests/minute, spoofed forwarding headers, invalid JSON, health and production origin filtering. Validate trusted proxy and per-client rate limiting behind the real host before go-live. No remote load test.
- Eight linked Supabase migrations through 0008. Live billing read confirmed false, zero subscriptions and zero transactions. Mobile and admin project URLs matched backend. No matching configured private server values found in client env or compiled admin assets. Previous credentials posted in chat require rotation outside the workspace. No saved secrets overwritten.
- PASS live Supabase temporary accounts and cleanup, sign-in, role denial, RLS and private Storage isolation, resume parsing, matching, bookmarks, tracker, interview isolation, Realtime deduplication, recovery code replay denial and password changes. Signup and recovery tests used generated codes without inbox delivery. Support ticket duplicate and candidate reply denial checks passed. See artifacts/*-20.log.
- PASS anonymous admin and candidate denial in Chromium, candidate received 403 and protected content remained absent after reload. Admin read tests used a loopback test identity with live records. Billing UI ran with isolated data. Owner browser session and production mutations remain untested.
- PASS 37 isolated browser renders under artifacts/ui20. Rendering used test state and web substitutes for native modules. These are layout checks. They do not certify physical Android, every interactive path, pixel parity, accessibility, or offline recovery.
- PASS Gemini HTTP 200, ten validated interview questions in 2.936 seconds, one request then cache hit. PDF and DOCX parsing passed and 1000 local scoring runs took 24 ms. Groq and SMTP unconfigured. Google OAuth returned 302 to Google. User consent, Android callback, external OTP delivery and real email reminders remain unverified.
- PASS live scan of 12 enabled sources from 126 catalogued. 38 pages, 1783 fetched, 1264 duplicates, 519 rejected URLs, zero new or updated jobs and zero scan errors. Official ATS feed check of 1200 published jobs confirmed 1197 and expired three. Schedule enabled every 180 minutes. Full unattended recurrence was not observed. Keep other sources restricted pending platform permissions and working connectors. See artifacts/scan20.log.
- PASS Firebase client in MatchVerse/google-services.json corrected from double extension. Package ai.matchverse.careers and project matchverse-ai-da83c matched one Firebase registration. FCM V1 validation and Firebase management returned HTTP 200. Supabase has zero enabled devices. Expo session and EAS project ID absent, push disabled. No ADB device attached. Delivery and notification routing are unverified.

## Hosting and release gates
- Deployment URLs unavailable. No configured API or worker host, authenticated hosting target or production domains were provided. Connected Netlify search returned no matching project. Admin points to localhost, backend allowlist contains only development origins and EXPO_PUBLIC_API_BASE_URL is missing. Release guard rejected incomplete production settings. No deployed health, HTTPS, logs or rollback rehearsal. Local health passed.
- Provide the existing hosting project and domains. Set admin VITE_API_BASE_URL, mobile EXPO_PUBLIC_API_BASE_URL, backend CORS_ORIGINS and Caddy hosts to matching secure origins. Inject private variables via server secret storage. Use the existing Compose services and Caddyfile.example. Test HTTPS health, CORS preflight, auth denial, admin login, worker heartbeat and logs in staging before promotion. Keep a single active scan worker.
- Authenticate with the owning Expo account, link the intended EAS project, supply EXPO_PUBLIC_EAS_PROJECT_ID, client config in EAS and configure FCM V1 push credentials through the secure Expo workflow. Verify on a physical device including background receipt, tap routing, Google consent, callback, app restart and offline recovery. Rebuild with production HTTPS before distribution.

## Rollback instructions
- No hosted release to reverse. Before deployment record previous API, worker and admin image digests, HTTPS routes, secure configuration versions and mobile version code. On regression stop the new worker, restore the prior images and compatible settings, verify /health and authorization, then start one prior worker and confirm queue progress. Leave monetization off. Preserve all data and audit records. No schema rollback is needed. Review any disputed expired listing against the official ATS before restoring. For internal Android rollback keep the prior signed artifact and preserve device data. Use a compatible higher version code and the same signing identity for an in-place update.

## Local Android outputs
- D:/Matchverse ai/artifacts/MatchVerse-0020-arm64-internal.apk (23,436,623 bytes). Local release-mode build using debug test key. apksigner exit zero, v2 verified. Package ai.matchverse.careers, version 1.0.0 code 1, ARM64, POST_NOTIFICATIONS permission. Gradle processReleaseGoogleServices completed. No installation or device test.
- D:/Matchverse ai/artifacts/MatchVerse-0020-unsigned.aab (77,240,524 bytes). Unsigned preparation artifact with base manifest and React Native libraries for arm64-v8a, armeabi-v7a, x86 and x86_64. No JAR signature entries. Neither file is suitable for Play upload. Configure HTTPS and EAS, increment version code, rebuild with approved signing and validate on physical hardware. Release backend calls are unavailable in these artifacts because no HTTPS endpoint was configured.
- Local native build used existing D:/MVBuild-287ff4/app staging workspace, current mobile source and Firebase client. Both Gradle tasks succeeded. Local logs apk20.log and aab20.log in staging. Both archives were checked for matching configured backend secrets and private key markers. SHA-256 verified against artifacts/SHA256SUMS-0020.txt.

D27C0EF6442943A921E45868CBDB63430F650FF5DF3467CB4026475CFBD12BBC  MatchVerse-0020-arm64-internal.apk
C39858F8F299DF1FE5B90901723BF0962817F6E4394D62CCE081B8C780C2A412  MatchVerse-0020-unsigned.aab

## Previous checkpoint 0019

## Monetization preparation
- Approved migration 0008_billing.sql applied to the linked MatchVerse Supabase project. Five RLS-protected tables, service-only revenue view and transactional change audit. No client grants. Server ledger and subscription writes intentionally disabled.
- Admin > Monetization is lazy loaded. Configure monthly, yearly and promotional INR prices, percentage campaigns, unique generated coupons, trial durations and time-limited account grants. New records default to disabled. Local times are saved in UTC. Windows include start and exclude end. Disabling preserves history. A stale revision must be refreshed before editing.
- The database flag stores admin intent. Live read confirmed false with no records, subscriptions, revenue events or audit residue. Provider verification and activation are hard-disabled in this release. All existing features stay free. No payment UI, provider SDK, purchase endpoint or mobile code change.
- Future work requires separate approval. Implement a trusted Google Play or RevenueCat adapter, verification and replay protection, reconciled refund handling and audited provider ingestion before considering explicit activation. Never accept verification flags or purchase claims directly from a client. Reuse canAccess only with trusted server inputs.

## Verification
- Backend and admin builds passed. Backend suite 45/45. See artifacts/billing-tests.log and billing-admin.log.
- MatchVerse/supabase/billing-smoke.sql ran with rollback. Checked RLS, privileges, admin trigger, flag change, all item types, revisions and audit. backend/tests/billing-read.mjs checked the linked database via a loopback test admin identity.
- backend/tests/billing-ui.mjs used an isolated Chromium component fixture for flag, coupon generation, scheduling, edits, disabling and navigation. No live financial transactions or authenticated owner dashboard write test. No API or admin deployment, APK or AAB.

## Previous checkpoint 0018

2026-12-23. Release blocked. No APK, AAB, signing, deployment, migration or SkillVerse changes.

## PASS
- Server credential moved with hash verification and restricted Windows ACL. Excluded credential paths from Git and image contexts. Backend npm run check:firebase obtains scoped OAuth tokens and calls FCM V1 validate_only and Firebase management. Both returned HTTP 200. No notification dispatched. Production Android config now checks project as well as package.
- Backend build and 41/41 tests pass (tests18c.log). Fixed test contamination from inherited SMTP_SECURE, covered mismatched TLS settings and STARTTLS. Admin production web build and mobile tsc --noEmit and eslint src exited 0. Browser layout smoke rendered 37 views with isolated test state (ui18, test21918.log, ui181218.log). This does not certify native interactions, every button or pixel parity.
- Live Supabase sign-in, two-account Storage and record isolation, resume parsing, discovery, tracking, saved jobs, interviews, Realtime and duplicate suppression passed. Generated signup/recovery OTP verification, replay denial and password change passed without sending email. Temporary accounts removed. See supabase-flow-18.log, recovery-smoke-18.log and status-live-18.log.
- Candidate admin access returned 403 and Chromium confirmed protected content absent after reload. Anonymous page, catalog, users, job overview, ticket reads, queue status, redaction, progress, audit and delivery checks passed. Positive admin reads used an ephemeral loopback identity. Candidate support ticket duplicate protection and forbidden replies passed. See admin-*-18.log.
- Gemini HTTP 200, 10 validated interview questions and cache hit with one request. PDF and DOCX passed. 1000 local scoring iterations took 31 ms. See live-inference-18.log and documents-smoke-18.log. No live dual-provider failover or comprehensive semantic relevance benchmark.
- 126 source records matched, 12 enabled. 12 completed, 38 pages, 1786 fetched, 55 inserted, 33 updated, 1179 duplicates, 519 rejected URLs. Schedule enabled at 180 minutes. See scan18.log and sources-0018.json for per-source gates. Registry snapshot was taken during scan, use scan log for final counts.

## FAIL and recovery
- First verification partial. 1016 valid, 4 expired, 184 Paytm records hidden on feed error. Initial error subtype unavailable. Lever subsequently returned 186 entries. Restored only 184 matching rows from that scan with verified URL, title, expiry and unchanged timestamp. Bounded concurrent verification, added retry for empty/malformed responses and safe board diagnostics. Fresh read-only check passed all 1200 published links with zero errors (verified18.log). Verification checks official ATS feed membership.
- Root google-services.json lacks the required Android client. Firebase returned zero matching Android registrations. Do not copy that file into the mobile app.

## BLOCKED and required actions
1. In Firebase project matchverse-ai-da83c open Project settings > General > Your apps > Add app > Android. Register ai.matchverse.careers. Download the matching google-services.json into D:\Matchverse ai\MatchVerse\google-services.json. Set GOOGLE_SERVICES_JSON=./google-services.json locally and supply the client file via a secure EAS file variable for remote builds. Keep the server key out of mobile. See [Firebase Android setup](https://firebase.google.com/docs/android/setup).
2. In MatchVerse mobile folder authenticate with the owning Expo account, link the intended project with npx eas-cli init --id <existing-project-uuid>, set EXPO_PUBLIC_EAS_PROJECT_ID and HTTPS EXPO_PUBLIC_API_BASE_URL. In npx eas-cli credentials -p android configure the FCM V1 push key for that project after authorizing credential upload. Expo transport needs this separately from local [FCM validation](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages/send). No enabled devices, push disabled. After approved native build, register a physical device, enable push and verify receipts, background reminders, alerts and tap routes.
3. Supply rotated Groq key and Gmail App Password in backend/.env, never chat. Verify SMTP with port 587 and SMTP_SECURE=false before enabling delivery. Test actual support replies, alerts and reminders. Supabase Google initiation returned 302. Complete consent and matchverse://auth callback, inbox signup/recovery, session restart and offline tests on Android. Verify owner admin login and write actions in staging.
4. Keep remaining 114 sources disabled until individually permitted. HireDoor requires automation, session and listing reuse authorization. LinkedIn requires licensed job search/redistribution access and approved connector. Rotate exposed passwords. No restricted browser scan performed. Observe a full unattended three-hour recurrence.
5. Configure production DNS, TLS and approved CORS origin. Use Caddyfile.example with the loopback Compose ports. Validate on staging, review signing ownership and complete native and load tests before separate signing/build/deploy approval.

## Previous checkpoint 0017

Focused integration checks only. No APK, AAB, deployment, paid inference, provider login, or change to the working Gemini, matching, interview or scraping pipelines.

## Verified

- One authorized sign-in email sent to the verified initial admin. Supabase Auth returned HTTP 200. Gmail metadata matched one message in Inbox and none in Spam after the request. No email content, sign-in URL or OTP accessed. Inbox delivery is verified for this one message only. This does not verify Gmail SMTP or a numeric OTP in the template. See artifacts/otp-delivery17.log.
- A fresh SDK Google request used PKCE S256 and matchverse://auth. The returned Google authorization request pointed to the linked Supabase /auth/v1/callback. Google redirected to its account entry page with HTTP 200. Account selection, consent and authenticated return to Android still require the account owner.
- Android ignores denied, malformed and ambiguous browser returns. Duplicate Android callbacks share a code exchange. Invalid Firebase package or server credential files are rejected. Push registration checks project configuration before requesting notification permission. Three focused logic tests passed in artifacts/focused17.log. Mobile and admin TypeScript and focused mobile lint passed. No device execution.
- Live admin browser test against local Vite and API plus MatchVerse Supabase. A temporary candidate received 403. Local Auth session cleared and protected tables remained absent on reload. Temporary account removed. See artifacts/denial17.log.

## Manual requirements

- Set a newly rotated GROQ_API_KEY server-side, verify free-tier billing and set ENABLE_GROQ=true. Never use the exposed key.
- Provide SMTP_PASS through server secrets for matchverseai.support@gmail.com. Keep port 587 and SMTP_SECURE=false with mandatory STARTTLS. Restart the backend and use Admin Support email verification. Enable SMTP_ENABLED and ENABLE_EMAIL_WORKER only after verification and reviewing pending mail. Restart the worker and verify controlled delivery.
- Google Cloud web client redirect URI must be the linked Supabase Auth callback. Check Supabase redirect allowlist for matchverse://auth and matchverse://forgot-password. Use an eligible Google account for the consent test. For numeric email codes check that the Supabase templates contain {{ .Token }}.
- Set EXPO_PUBLIC_EAS_PROJECT_ID and GOOGLE_SERVICES_JSON pointing to a Firebase Android client file for ai.matchverse.careers. Configure FCM v1 server credentials in EAS. Enable ENABLE_PUSH_WORKER and register a physical Android device on an explicitly approved future build. Verify foreground, background and receipt delivery. No enabled device tokens or connected Android devices were present.
- HireDoor needs written authorization for authenticated automated retrieval and listing reuse, plus approved endpoints and limits. LinkedIn needs licensed retrieval and redistribution API access with an approved connector. Both disabled. No portal or partner vault credentials found. An ordinary account password is insufficient. Rotate exposed credentials and do not send passwords in chat.

## Previous checkpoint 0016

Windows source workspace. No APK/AAB, production signing, deployment, new migration or changes to SkillVerse. Local service processes were not restarted.

## Verified

- Rechecked the saved server environment and confirmed a verified admin profile for the requested account. Preserved existing secret values. Enabled Gemini after free-tier confirmation. Port 587 now uses SMTP_SECURE=false, mandatory STARTTLS, TLS 1.2 or later and certificate verification. A real Nodemailer connection negotiated Gmail STARTTLS without credentials. No message sent.
- Gemini initially timed out and returned an invalid structured response. Added response schemas, bounded timeouts, multi-part parsing and validation. Free-tier request returned HTTP 200, ten interview question/answer pairs across five categories, 615 total tokens, 3358 ms. Repeat cache hit, one HTTP request. See artifacts/ai16b.log. Two sample skill lines returned both requested skill sets in a validated Gemini HTTP 200 response after timeout. The skills16b log's local label is the initial test harness variable before source reporting was wired. The validated response was external. Mobile now identifies the actual provider or rule-based fallback. Cross-provider fallback was exercised with controlled test responses only.
- Added Notion and Atlan public feeds, filtered unlisted Ashby jobs, and expanded Indian location coverage. Six feeds scanned. 112 retained, 105 duplicates, 7 inserted in 6.6 seconds. Independently verified every new listing against the relevant official ATS feed. 1,149 total published at check. The schedule is enabled for 180 minutes. See artifacts/scan16.log, urls16.log and readiness16.log.
- Authenticated admin vault UI permits entry of rotated credentials. Restricted sources stay disabled. Vault lookups now return only source-specific fields. Passwords disclosed in chat were not copied into files or used for login. Rotate both passwords before using new credentials.
- Backend and admin compilation, mobile typecheck, focused lint and 14 targeted tests passed. See artifacts/test16.log. No live owner login or full physical-device walkthrough.

## Open gates

- SMTP_PASS and GROQ_API_KEY are blank. Delivery and Groq remain off. Add rotated secrets securely, verify the Gmail account, then enable the delivery worker. No inbox delivery verified for application notices or Supabase Auth OTP.
- HireDoor needs permission covering authenticated automated access and job reuse. LinkedIn needs licensed job retrieval and redistribution access. A personal login or local flag provides neither. No portal automation attempted.
- Google OAuth initiation HTTP 302. Consent and Android return unverified. EAS project, Firebase Android client file, FCM setup, physical device and public HTTPS mobile API endpoint still missing. Zero registered push devices. Reconfirm all authenticated mobile flows and admin mutations before release.

## Previous checkpoint 0015

Windows workspace D:/Matchverse ai. No mobile builds, deployment, migration, external messages, SkillVerse changes or credential-file edits. Existing processes were not restarted.

## Verified changes

- Backend runtime resolves backend/.env relative to its own module in src and dist. Confirmed a different inherited Windows Gemini value and used the project value in development. Production injection takes precedence. No raw keys logged. Root invocation of both variants matched the project settings. Credential aliases and worker failure isolation passed in artifacts/runtime15.log.
- Started mail and alert handlers consistently when running the standalone backend with the relevant flags. Isolated receipt failures from other alerts. Live overview adds device counts, mail and push configuration. artifacts/readiness15.log uses a temporary loopback test identity for admin reads and live Supabase data. This is not a live owner login test.
- Added India-focused AlphaSense, Anthropic and Yugabyte boards. Greenhouse scan covered 19 boards in 36.8 seconds. 490 retained, 449 duplicates skipped, 41 added, zero scan errors. Fresh official feeds confirmed unique exact URLs and matching titles for 28 AlphaSense, 8 Anthropic and 5 Yugabyte jobs. Published count 1142 at verification. See artifacts/scan15.log. Existing schedule enabled at 180 minutes. Portal authorization and read-only SkillVerse findings from 0014 still apply.
- Single-job matching now filters by ID and expiry in the database. Synchronized mobile skill extraction with backend. Replaced fetching all bookmarks on job detail with owner-scoped lookups. Refreshes listing before opening employer link. Prevented a duplicate submission action from overwriting an existing application. Preserves notes and timestamps. Support retries verify matching records before acknowledging duplicates.
- Temporary-account integration checks passed invalid-ID rejection, one job lookup, saved-to-applied tracking, duplicate suppression, notes and status retention, ticket retry lookup and candidate admin denial. Both temporary accounts removed. See artifacts/activity15.log and artifacts/status-live15.log. Backend and admin builds, mobile typecheck and final focused lint passed. No full Android regression or live admin write test.

## Remaining release gates

- Gemini model metadata HTTP 200 with generation support. ENABLE_GEMINI absent. Billing approval pending for live inference. GROQ_API_KEY and SMTP_PASS are blank in the inspected 1073-byte backend/.env. Supply a rotated Groq key and Gmail App Password via secure server configuration. Check delivery before enabling workers. No live fallback or SMTP success claimed.
- HireDoor and LinkedIn login fields absent. No licensed feed, authorization for automated retrieval and redistribution, or approved employer origins configured. Login alone cannot lift restrictions. No restricted requests attempted.
- Google authorization returned 302 to Google. Device consent, callback completion, inbox OTP delivery, FCM and full Android workflows remain open. No physical device attached. Zero registered devices, push worker disabled. Need EAS project, Firebase Android file, FCM credentials and approved HTTPS API endpoint.
- Production signing, mobile build and deployment remain gated. Restart the API and worker with the current build during an authorized rollout.

## Previous checkpoint 0014

23 December 2026. Source updates only. No APK, AAB, migration, production signing, deployment or SkillVerse modification. Running processes have not been replaced. The next release requires explicit approval.

## PASS

- Inspected the HireDoor adapter source in SkillVerse read-only. No session, profile, data or infrastructure reused. Retained stricter MatchVerse matching against a unique, independently verified employer posting. Chromium handles nested structured data, malformed sibling links, country objects, alternative next-page selectors, session expiry and per-page counts. Live restricted sessions remain untested.
- Greenhouse processed 16 feeds in 25.8 seconds. Of 449 retained rows, 11 were inserted and 438 skipped as duplicates. Zero scan errors. Independent fresh Greenhouse feed comparison confirmed exact titles and unique official URLs for New Relic 7/7 and Mixpanel 4/4. See artifacts/scan14.log. This does not establish that the final application forms accept submissions.
- artifacts/sources-0014.json records 126 registered sources and their individual status. Twelve enabled, none of those twelve blocked by the adapter gate. This run targeted Greenhouse only.
- Live Supabase test via admin-generated tokens without mail delivery. Signup and recovery used eight digits. OTP verification, password change, old-password rejection and replay rejection passed. Temporary account removed. See artifacts/recovery14.log. Fixed six-digit recovery UI, added PKCE recovery return handling and guarded against stale account profile reads. Browser paste check passed at 320px in artifacts/ui14/otp.jpg using test digits.
- Admin shows source blockers, provider model and most recent outcome, cooldown and SMTP failure reason. Refreshed admin tokens trigger role validation. Client API requests have additional destination checks. Mobile registration explains notification permission failures. Interview preparation no longer caches local fallback as a successful external request.
- Backend, mobile and admin TypeScript checks and focused mobile lint passed. Eighteen targeted checks in artifacts/tests14.log. Subsequent seven provider checks include six overlapping tests and one new restricted-source check in artifacts/provider14.log. Provider fallback tests use controlled responses.

## BLOCKED and unverified

- HireDoor requires explicit automated access and listing reuse authorization or a licensed feed. LinkedIn requires a licensed retrieval and redistribution agreement with a supported connector. The LinkedIn posting API concerns publishing jobs. See https://learn.microsoft.com/en-us/linkedin/talent/job-postings/api/overview . No portal login fields in backend/.env, no stored credentials, no RapidAPI key and no employer origin allowlist. Personal accounts alone cannot enable restricted scanning. Naukri, Foundit, Indeed and Internshala also need licensed feeds. Unstop needs explicit permission. All seven disabled in Supabase.
- Gemini model metadata returned HTTP 200 with generateContent capability. Inference disabled and billing approval outstanding. Groq GET models without a key returned 401. Configure a rotated server key and enable only after authorization. No paid inference performed.
- Gmail SMTP port 465 returned verified TLS and 220 greeting. SMTP_PASS missing and delivery disabled. Google and email providers enabled, signup permitted and email autoconfirm off. Inbox delivery, deep-link redemption on Android and Google consent remain unverified.
- No EAS project ID, Google services file, public HTTPS mobile API URL, registered push devices or physical Android device. Push worker disabled. No FCM success claimed. Full authenticated 37-screen walkthrough, admin write controls, notification delivery and production readiness remain unverified.

## Previous checkpoint 0013

23 December 2026. Test release only. See MATCHVERSE_RELEASE_CHECKLIST.md for remaining gates.

- Confirmed requested owner email in Auth before updating only the matching candidate profile. Read back admin. Verified Google provider redirect to Google without account consent. Added PKCE, Android callback, signup code entry, authenticated email check for server admin, session error redaction, connected account state and notification foreground reconciliation. Removed duplicate Gemini key from mobile environment.
- Live scan completed 12 enabled sources in a registry of 126. Schedule enabled at 180 minutes. Added strict Druva employer path and Greenhouse ID validation. Follow-up Greenhouse scan inserted six. Independent official feed recheck matched 1090 of 1090 published records. No duplicate apply URLs or overdue rows. See artifacts/scan13.log and verify13.log. No claim that each final web form was opened. Source credentials do not grant crawling permission. Restricted portals remain off. No SkillVerse changes.
- Scan progress, feed counts, rejection and duplicate counters, error redaction, AI configuration and cooldown, API uptime and duration in dashboard. Poll scan runs during active scans. Final duplicate counter includes skipped unchanged rows. Late logging and lookup changes covered by build and tests after live scan. Local pre-existing worker was not replaced. Restart with current dist at approved rollout.
- 33 backend tests, builds, admin read and anonymous smoke, Android TypeScript and lint passed. PDF and DOCX local extraction passed. 1000 scoring calls took 48 ms excluding I/O. Improved explicit work experience detection and short keyword matching. Provider model metadata HTTP 200. Inference disabled, no paid requests. AI fallback tests use simulated providers.
- Two-account integration passed sign-in, admin denial, private Storage isolation, resume matching, bookmarks, tracker and interview isolation. First Realtime insert was missed. Repeat passed with deduplication. Test accounts cleaned up after both runs. Logs in artifacts/flow13b.log. End-to-end delivery reliability remains open.
- Test APK and AAB signatures and configured secret scan passed. Android 15 emulator installed APK, opened auth link, launched Chrome first-run screen from Google button, returned to login for protected applications link, rejected blank email. Android System UI stalled once and recovered. Captures in artifacts/ui13. No physical device connected. No full authenticated 37-screen walkthrough. No public API endpoint in this test build. Google consent, live OTP, SMTP App Password, push delivery, Groq rotation, live provider inference, admin mutations and production rollout remain open. No migrations, signing with production keys or deployment.

## Previous checkpoint 0012

PDF UI pass. MatchVerse branding with blue-teal M, Plus Jakarta Sans approximation, shared typography and controls, updated job and account views. See artifacts/MatchVerse-UI-0012.html. Browser render checks passed for 37 screens. Six Android 15 captures (02-05, 36, 37). System UI stalled once and recovered. Real listings, unavailable features and font differences remain. Pixel parity and physical device unverified.

TypeScript, lint and test signatures passed. ARM64 test APK and AAB in artifacts. Staged Gradle defaultConfig externalNativeBuild cmake argument -DCMAKE_OBJECT_PATH_MAX=250 and expo.useLegacyPackaging=true. No production signing.

## Previous checkpoint 0011 (UI comparison and Android runtime)

- Captured the 18 remaining browser layout states using a public posting and isolated test fixtures. All 37 browser states rendered at 390 x 844. No test records inserted. No employer actions performed. The offline comparison artifacts/MatchVerse-UI-0011.html has 37 verified image pairs and shows native screenshots for 02-05 and 36-37. See artifacts/UI-COVERAGE-0011.md.
- Fixed escaped job markup, collapsible descriptions, match summary, empty salary cards, resume state and stray whitespace. TypeScript and lint passed.
- APK 0010 failed to start under Android 15 ARM translation. Enabled extracted native libraries with with-android-libs.js and built using -Pexpo.useLegacyPackaging=true. APK 0011 installed and opened successfully on emulator-5582. Confirmed live Home cards, Sign In, Create Account, Reset Password, Terms and Help. UI tests only. The physical phone appeared unauthorized and disconnected. No authenticated device walkthrough, OTP or push delivery verified.
- Debug-signed ARM64 APK and AAB verified in artifacts/MatchVerse-0011-arm64-test.* and SHA256SUMS-0011.txt. No production signing or deployment. Existing release gates stand.

## Previous checkpoint 0010 (mobile UI, database unchanged)

23 December 2026

- Compared the supplied MatchVerse Mobile UI Implementation Guide v2 with the existing screen source. All 37 PDF entries map to 35 route files, including three job detail tabs. See artifacts/UI-COVERAGE-0010.md.
- Updated signed-out Home, carousel, authentication headers, resume summary, preferences, search and match filters, employer and score panels, application and interview tracking, editor cards, saved company grouping, notification controls and support. Retained real employer links and unavailable states. No mock recruiter messages or fabricated offers.
- PASS TypeScript and ESLint with zero warnings. Isolated React Native Web smoke test at 390 x 844 for 19 screen states, including real public listing cards and empty records. Fixed clipped filter tabs. Offline comparison artifacts/MatchVerse-UI-0010.html includes all 37 references and 19 browser previews.
- PASS ARM64 test APK and AAB builds, signature verification and configured secret checks. Files under artifacts/MatchVerse-0010-arm64-test.* and SHA256SUMS-0010.txt. Test signing only.
- No physical device attached. No full visual parity claim. The remaining 18 views have source mapping only. Recruiter messages, social sign-in, signing an offer, and some document or compensation details remain dependent on actual service and data availability. Release gates from checkpoint 0009 remain open.

## Previous checkpoint 0009 (database 0007)

23 December 2026

- Read-only SkillVerse HireDoor inspection. No code copied or infrastructure used. Official feed matches remain mandatory. Partner sites are disabled pending authorization. Added Freshworks India through SmartRecruiters with pagination and Trexquant Investment India through Workable. Single Lever scan and final Scan All completed 12/12. Three-hour schedule enabled, local worker PID 5024. All 1083 published jobs verified, 26 Freshworks and 4 Trexquant. No duplicate URLs, insecure URLs or expired rows. A transient 61-row verification failure prompted a shared retry with a rate-limit regression test. Final verification 1083/1083. Ranking took 721 ms excluding database reads.
- Backend 29/29 tests, builds, admin read and anonymous smoke passed. Checked 126 catalog controls, user/job/analytics/support endpoints and credential filtering. No real user management or moderation writes. RLS enabled on six checked tables including Storage, no direct authenticated queue read or reply insertion. Account and Storage isolation flow last passed at 0008.
- All mobile lint warnings fixed. TypeScript passed. Removed duplicate backend secret from mobile env. APK/AAB signatures, changed bundles and configured secret scan passed. Debug-signed ARM64 files under artifacts/MatchVerse-0009-arm64-test.* and SHA256SUMS-0009.txt.
- Docker hosting configuration added. See MATCHVERSE_RELEASE_CHECKLIST.md. Docker runtime unavailable. Chromium offline launch passed. No physical Android, public API URL, live OAuth provider access for Groq key rotation, Gmail App Password, partner authorization, live inference approval, push confirmation or production signing. No deployment. Live OTP, mail and device flows remain open.
 
## Previous checkpoint 0008 (database 0007 applied)

23 December 2026

- Applied only 0007_support_email.sql to linked MatchVerse. Approved transaction in MatchVerse/supabase/support-smoke.sql rolled back successfully. Ticket isolation, restricted fields, replies, opt-in triggers, queue privacy and dedup passed. Three Realtime tables confirmed. Two live temporary accounts cleaned up after sign-in, private resume storage, isolation, matching, bookmarks, tracker, interview, admin denial and notification Realtime checks.
- PASS 27 backend tests and build, admin production build and two smoke scripts, mobile TypeScript, lint 0 errors and 32 warnings. Fixed stale job details, splash state, support reply navigation and initial loads. SMTP verification now bound to configuration. Offline provider tests passed. Alert paging fixed and email generation independent of push dispatch.
- Worker refreshed PID 7820. Last scan 10/10 enabled, 126 registered. 1054 published, no duplicate URLs, non-HTTPS links or past-due rows at check. Ranking benchmark 679ms plus 5778ms reads. Restricted connectors remain disabled.
- ARM64 debug-signed artifacts/MatchVerse-0008-arm64-test.apk and .aab verified, SHA256SUMS-0008.txt saved. Bundles differ from 0007, contain reply navigation and passed configured secret checks.
- BLOCKED physical runtime, full 37-screen and offline device testing, OTP, real SMTP and push delivery, provider inference, restricted source authorization, production signing and deployment. Gemini model metadata 200. Gmail sender configured, password blank. Rotate exposed Groq secret before use. See MATCHVERSE_RELEASE_CHECKLIST.md.

## Previous checkpoint 0007 (local code and test builds, database at 0006)

23 December 2026

- PASS backend build and 25 tests, admin build, admin access and redaction smoke tests, mobile TypeScript. All 126 sources listed. Scheduled run completed 10/10 enabled sources with no reported errors. Local independent worker refreshed after completion, interval 180 minutes. Host must stay running.
- Greenhouse added five employer feeds, 436 fetched, 226 inserted. Official URL check passed 1057/1057 at verification time. Restricted integrations including HireDoor remain gated. No SkillVerse access.
- Gemini and optional Groq structured fallback, quota cooldown and caching tested with simulated providers. Interview practice has five categories and local answers. No paid inference or email sent.
- Help Center and admin support UI, SMTP templates and worker added. Interrupted sends require review. BLOCKED pending explicit migration approval. Next schema needs candidate_preferences email_support/email_jobs/email_interviews default false, owner-only support_tickets and support_replies with Realtime, service-only email_queue with unique dedup_key, ticket/reply and notification triggers checking opt-ins. Test RLS and queue before enabling delivery. SMTP and Groq unconfigured.
- Signed ARM64 test builds in artifacts/MatchVerse-0007-arm64-test.apk and .aab, SHA256SUMS-0007.txt. Signature and configured server secret checks passed. No ADB device attached. Physical workflow, push delivery, public HTTPS backend, release signing and deployment outstanding.

## Previous checkpoint 0006

23 December 2026

## Verified
- Approved migration 0006 applied to MatchVerse. No SkillVerse infrastructure was used.
- Dashboard-independent Scan All processed 10 enabled and eligible sources without a recorded error. There are 126 registered sources and 12 currently eligible adapters. Unsupported, restricted or unconfigured integrations are unavailable. JSearch requires provider authorization and explicit server configuration before use.
- Live scans inserted 122 jobs. After verification, 831 distinct published application URLs remained across 16 employers. Location text identified 442 India-related roles and title text identified 64 entry-level or internship roles. Categories overlap. Verification compares official board records, titles, employer identity and approved URL patterns. No external applications submitted.
- The three-hour schedule is saved in Supabase. The local worker started as PID 15212 and was running at the final check. It requires a running host and network. Restart with npm run worker from backend if the host restarts. For production, supervise the worker process separately from the admin dashboard. The Stop button finishes the current source before stopping.
- Backend build and 20 tests passed. Admin production build, anonymous Chromium login smoke test and loopback admin read tests passed. The read tests use an injected test identity. A real admin browser login remains untested.
- Live temporary-user checks passed email/password login with preconfirmed accounts, candidate admin denial, text resume Storage upload, parsing and matching, bookmarks, application tracking, interviews, checklist and notes persistence, cross-user isolation, and credential and control table access restrictions. The initial Realtime test missed its event. The retry with the signed-in client passed Realtime and duplicate prevention. Both runs cleaned up their temporary users and documents.
- Gemini model metadata returned HTTP 200. Paid inference was not run. The [upstream MIT project](https://github.com/ai-job-search-dev/ai-job-search) informed the deduplicate-and-rank workflow. Matching uses local concepts, aliases and eligibility checks, with opt-in Gemini skill enrichment. Keep MV_CREDENTIAL_KEY stable in a server secret manager. Never copy it into a client or logs.
- Android TypeScript and Gradle passed. New artifacts are artifacts/MatchVerse-0006-arm64-test.apk and artifacts/MatchVerse-0006-arm64-test.aab. Both signature checks and compiled bundle secret scans passed. Hashes are in artifacts/SHA256SUMS-0006.txt. They are ARM64 debug-signed test packages. Earlier artifacts were preserved.

## Remaining release gates
- ADB listed no device. Physical installation, email verification and recovery, PDF and DOCX picker flows, foreground and background push delivery and taps remain unverified.
- No public HTTPS backend was configured for the test packages. They use Supabase and local fallback matching. Set EXPO_PUBLIC_API_BASE_URL before a production build. Provide EXPO_PUBLIC_EAS_PROJECT_ID, GOOGLE_SERVICES_JSON, production signing and matching FCM credentials for ai.matchverse.careers. Production and production-apk EAS profiles are prepared. No cloud build or deployment was started.
- ENABLE_PUSH_WORKER is separate from scan scheduling. Keep it disabled until approved for delivery. Verified status events require a trusted employer integration that writes to application_events. Personal tracking does not generate employer events. Real provider status delivery, restricted platforms including HireDoor, recruiter messaging, support tickets and signing offers are not connected.
- Android staging and SDK are on D:/MVBuild-287ff4 because C has limited free space. Existing test APK and AAB are not Play Store releases.

## Historical checkpoint 0005

23 December 2026

## Supabase
Migration 0005 applied after approval. All 126 source records remain. The live audit found 709 unique published application URLs across 11 employers after 538 aggregator links were hidden. A location-text filter found 321 India-related records. A separate title filter found 61 internship or entry-level roles. These groups can overlap. All 709 URLs matched titles and employers in official ATS feeds at verification time. No application was submitted externally.

The resumes bucket is private. Eight candidate tables have owner policies. The anonymous client received 401 for resumes and admin events, zero hidden listings, and 11 active employers. Applications and notifications are in the Realtime publication.

## Local builds and release
Backend TypeScript, 16 tests, admin production build, anonymous browser smoke test, mobile TypeScript and Android JavaScript export passed. Native Gradle initially exhausted space on C. Retry staged in D:/MVBuild-287ff4. The generated local release variant uses a debug signing key and arm64 only. Do not distribute it as a production release.

The mobile app uses ai.matchverse.careers as a proposed package ID. EAS preview builds an APK and production builds an AAB. Configure EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY and EXPO_PUBLIC_API_BASE_URL in EAS. The API must use HTTPS for releases. Configure the EAS project, production signing and FCM before distribution. Keep secrets on the server. Never upload the local .env files. Rebuild the app after changing public endpoints.

Build backend/Dockerfile with backend as the build context. Set backend environment variables using backend/.env.example. Run one scheduler instance with ENABLE_SCHEDULER=true. The deployment needs an independent worker image with Playwright Chromium and a private local profile directory for explicitly approved employer portals. Use npm run login:employer -- https://approved-employer-host/login from backend only after setting APPROVED_EMPLOYER_ORIGINS. No third-party platform permissions were supplied. Do not reuse any other project?s sessions.

Gemini model discovery succeeded. Inference is disabled by default pending cost authorization. ENABLE_GEMINI=true and explicit candidate opt-in are both required. Only selected skill lines are used. Re-run node scripts/sync-engine.cjs from MatchVerse when changing the backend scoring engine.

Use npm run build in admin with VITE_API_BASE_URL, VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY. Serve admin/dist over HTTPS. Restrict backend CORS_ORIGINS to trusted origins.

## Outstanding validation
Test actual email verification and recovery, Android file picker and resume processing, device push delivery and tap handling, and authenticated admin workflows. No deployment was run. Restricted partner integrations, recruiter messaging, support tickets and offer signing remain unavailable. Terms and privacy content is a draft. Do not declare production readiness until these release gates are resolved.

## Final native checkpoint
Gradle succeeded on D after restoring missing files from the official react-native-reanimated 4.7.1 package and shortening a generated CMake directory. The tested Windows stage uses CMAKE_OBJECT_PATH_MAX=248 and replaces rngesturehandler_codegen_autolinked_build with gh in the generated Android-autolinking.cmake. C has less than 1 GB free. The Android SDK and build stage remain at D:/MVBuild-287ff4.

Both files in artifacts are ARM64 test builds signed with the Android debug certificate. APK signature verification and AAB jar verification passed. SHA256SUMS.txt matches both artifacts. The compiled JavaScript in both was checked for the configured Gemini and Supabase private values and contained none. No physical device or emulator was connected. No account creation or deletion was performed. Temporary-account test results are recorded above. Authenticated admin browser testing and production push delivery are pending.

## 0023 Android emulator verification
See artifacts/REPORT-0023.md and artifacts/android23/ for carousel and live jobs evidence.

## 0025 Promotions and Campaigns
See artifacts/REPORT-0025.md for migration 0010, Android emulator checks, admin browser tests and remaining deployment gates.

## 0026 Job salary, matching and banner QA
See artifacts/REPORT-0026.md. Production hosting and current Android runtime checks pending.

## 0027-0029 | Career intelligence and hero carousel
See artifacts/REPORT-0027.md and artifacts/REPORT-0029.md. Use artifacts/MatchVerse-0029-arm64-internal.apk for internal tests. 0028 was superseded before release.
## 0030 Android browser handoff
APK 0029 SHA256 matched the installed app on MVQA23. Cold start 10861 ms. Both slide 3 and slide 7 dispatched one new official SkillVerse HTTPS intent per tap. Chrome opened FirstRunActivity both times. Separate host HTTP check returned 200. Android landing remains unverified. No physical phone was connected and no remote deployment target or production API/admin domains were configured. No new APK or deployment.

## 0031 - Internal ARM64 QA
See artifacts/REPORT-0031.md for test evidence, APK hash and pending deployment, admin and physical device verification.

## 0032 - Local QA, no deployment
See artifacts/REPORT-0032.md. Internal APK signed, provider and physical-device verification pending. Migration 0012 local only.

## 0034 - Native mobile admin internal QA
See artifacts/REPORT-0034.md for native routes, access policy, signed APK, local LAN setup, tests, pending migrations and unfinished work. Internal only. No production deployment.
