# MatchVerse internal release 0043

## 26 December 2026

[Internal arm64 APK](releases/MatchVerse-0043-arm64-internal.apk) for ai.matchverse.careers, version 1.0.0, Android code 9. The v2 signature matches the Android debug signer used for 0042. Internal QA only.

SHA-256 D55866965DD1CE0E4789C106A5C8501ADEE3B80E47D52FD4CEB2E96B0E346A86

### Verified

- Initial code commit 3b47bb3. Signed APK commit c9161c2. Render returned HTTP 200 and phase 0043. Requests without a session returned 401 on scans/control, releases and hiredoor/status.
- 73 backend tests passed. Loopback Admin read tests used a test identity with live Supabase data. All 21 Android Admin loaders returned successfully and 339 action definitions had routes, labels and methods. No live account or billing mutations were tested. Mobile lint, TypeScript, two APK metadata tests and Gradle release assembly passed. The aggregate Gradle test task succeeded with no native unit test sources. The compiled bundle includes the updated Admin overview, worker status and Render endpoint.
- The Windows sign-in task uses the current account. The scheduled worker started under the current account, connected to Supabase and took the Windows lease. The two previous manual workers were retired. The scan_control row persists pending sources and supports stop, retry and scheduling. The scheduler is enabled at 180 minutes.
- All 25 enabled sources ran. The initial scheduled batch reported 553 insertions and 15,007 updates. Ashby completed 3,270 updates without errors. Greenhouse reported 20 errors on the previous worker, including a statement timeout. The scheduled Windows replacement processed a targeted retry through the shared queue at 13:10 IST. It fetched 9,249 rows, updated 14, inserted zero and reported zero errors. The retry processed mostly duplicates. It does not establish full-load timeout performance.
- The catalog verifier classified 17,200 of 17,203 published jobs as OK and three as dead. No invalid results or verification errors. This uses source-specific checks and does not test every application form. All 13 local board additions had published listings. The Windows worker and server need the same allowlist.
- The API now checks provider credentials separately from adapter availability. Restricted HireDoor access is blocked at the direct discovery route. No new HireDoor fetch. Of 336 leads labelled missing board, nine have a registered board, 13 have an exact employer name elsewhere in the catalog and 314 lack an exact match. No extra 46 records recovered. One other saved lead had low confidence. Local reports are under artifacts and excluded from Git.
- Private resumes bucket, public campaign-media bucket. Anonymous resume listing returned zero entries. The existing pre-0010 snapshot contains 126 sources, one scheduler row and one promotion. Supabase REST did not expose migration history. No schema changes or payment activation.
- Support contact remains in Help & Support. Admin uses the compact terminal with shared scan history, revision-safe refresh and clearer update messages.

### Open checks

A full recovery backup, migration ledger and all storage policies still require database access. The APK update lookup returned no published version. No APK was published through the update service. Testing authenticated Android actions through Render, the physical installation, the update installer and every dashboard button requires the Motorola and a valid Admin session. ADB found no connected device. Verify automatic startup after a real sign-in. Seven additional APIs lack provider keys. Restricted providers remain disabled pending permission.

## 0044 internal Android build

[Signed arm64 APK](releases/MatchVerse-0044-arm64-internal.apk) version code 10, internal QA certificate matching 0043. SHA-256 8270CBD3BDBB4CB652AF964F2B36B97E9E3CE76AD69E2DB75541B9C29C245117.

The Android Admin overview now shows scan progress, the worker lease, scheduling and terminal shortcuts. Source filters include failures. The client prevents duplicate live actions and invalidates pending reads around writes. Help & Support remains the only support address display. Payments remain disabled.

The first Windows batch processed 25 enabled sources from the 126-source registry, with 160 new jobs. Revalidation reported 17,326 OK, zero dead, zero invalid and 34 unresolved from a Mozilla timeout. No access was attempted for restricted portals. Of the other 101 integrations, 56 have access restrictions, 36 have no approved adapter or board, seven need credentials and two require additional API or employer configuration.

The updated Windows worker uses Chromium to read approved public Greenhouse JSON boards. Location exclusions were removed from verified ATS board scans while keeping India and early career ranking. Direct browser samples returned 157 AlphaSense and 300 Arbeitnow listings. Only 27 AlphaSense URLs were present before the expansion. The previous region filter excluded 130.

Checks passed for 76 backend tests, Android TypeScript, lint, release assembly, signer continuity and bundled configuration. The local Admin harness loaded 21 sections, simulated 331 action dispatches on the current data and found no missing routes. It exercises client routing without committing mutations. Physical Android interaction and end-to-end signed-in Admin tests remain outstanding. No device was visible over ADB.

## 0045 internal Android build | 2026-12-26

- Updated Admin navigation, tap targets, metric shortcuts, search, loading and error states, confirmations and compact terminal. Limited stale scan indicators and scoped request caching to the session. Payments remain disabled.
- Playwright exercised the React Native Web dashboard at mobile widths (320, 390, 430). Opened all 21 sections and read 21 endpoints with local test identity and live read-only Supabase data. Tested source filters (126 total, 25 ready, 101 blocked), terminal, status, forms, confirmation cancellation and APK draft review. Intercepted writes including start, stop, retry, revalidate and scheduler. No authenticated production phone session or update install verified.
- Backend build and 77 tests passed. Android TypeScript, lint, two release checks and Gradle assembleRelease passed. Internal ARM64 APK code 11 signed with the same Android debug certificate as 0044. SHA256 3B3243692E327C9A4BF95AFEB127DE0E9A6D153FA9E2A246A9FA9308AFC30495. No ADB device connected.
- Windows task active. Added fallback for evicted Chromium JSON and bounded batch splitting on database statement timeout. Ashby completed 76 pages, 4577 fetched, 50 inserted. Greenhouse reached 89 pages and was still processing at 18:25 IST.
- HireDoor has no approved feed or browser grant. No direct scrape or insertion. Rechecked 337 saved leads against 25632 published ATS records. Rejected a Malaysian full-time listing for an India apprenticeship after checking the official employer API. Added location and apprenticeship guards and regression test. Zero verified matches on rerun.
- Greenhouse finished at 18:26 IST with 13353 fetched, 778 inserted, 12567 duplicates, 8 rejected and zero errors. Combined with Ashby, 828 new jobs were inserted. GitHub release commit e99fb7f.

## 27 December 2026 | Admin simplicity and live updates

- Eight expandable groups, direct search, four headline totals, optional statistics and shorter action rows. Existing native routes and permissions remain in place.
- Focused sections listen for relevant published changes. Foreground fallback refresh runs every 45 seconds, every 15 seconds on Live and Automation, and every 20 seconds for the dashboard scan summary. Jobs, profiles, scan state and cron schedules were absent from the checked Supabase Realtime publication.
- TypeScript and lint passed. Mobile browser preview opened 21 sections and read 25 endpoints with no errors. Tested at 320, 390 and 430 px. Two simulated configuration events caused one refresh. A queued scan blocked a duplicate start. Start, stop, retry, revalidation and schedule writes were intercepted. No real payment or destructive action.
- No signed-in owner and candidate pair or connected physical phone. Native authenticated interaction and end-to-end delivery latency remain unverified. APK work paused at user request.

## 27 December 2026 | Admin section cards, owner refresh and salary capture

- Simplified section headers, dashboard navigation, small-screen overview, source diagnostics and status badges. Jobs now has a Pay listed filter. Shared salary labels highlight reported pay and keep expected estimates labelled.
- A shared owner-only long poll signals successful Admin writes on the same backend process. It carries only a revision. Supabase subscriptions and focused periodic reads still cover external changes and reconnects. The first rapid navigation run hit HTTP 429. Reusing the connection passed the rerun with 21 sections, 26 distinct read paths and no API errors. The preview used a local owner fixture with actual reads and intercepted writes. Two local listeners received a revision change. No signed-in phone session or production propagation measurement.
- Backend regression 94 passed in working tree. TypeScript and Expo lint passed. Pay listed showed 50 existing records on the first page. A public read-only check found structured salary in 653 of 878 OpenAI postings. No matching pay was extracted for Notion (174), Atlan (6), Palantir (315) or Grafana Labs (97). These are sample results, not a platform-wide audit. No inserts or bulk backfill executed. Next ingestion can populate missing pay from structured ATS fields and explicit INR salary, CTC or stipend text. Existing salary values are preserved.
- APK work remains paused. Production monetization remains disabled.

## 27 December 2026 | Admin sections and free Home offers

- Separated schedules and live terminal, removed duplicate role details, collapsed blocked HireDoor controls, moved the payment sandbox behind an explicit action and hid demo accounts and legacy billing items from default lists. Preserved underlying records. Restored the compact teal salary line from the 0026 screenshot.
- Subscriptions and Promotions offer draft, publish, pause, resume and version history. Public plans must be free. Home offers default to the built-in free plan with no coupon or payment. New campaigns no longer prefill an external destination. Live payments remain disabled.
- Applied 0019 to reconcile the duplicate local 0017 notification policy migration, then 0020 for free-only publication. Rollback checks passed for Home placement and rejection of paid public plans. No real public offer or payment created.
- Backend tests 95/95. Android type and lint checks passed. Mobile web preview covered 21 sections and 26 read endpoints. An initial jobs read returned 500 and subsequent checks passed. Browser fixture with two pages and in-memory writes verified plan and Home offer visibility through publish, pause and resume. Realtime signals simulated. No physical device or signed-in owner and candidate pair. Private screenshots remain local. No APK build.

### Dashboard and Reports follow-up
- Under database load, two report metrics were unavailable and a subsequent Overview request returned 503. Applied 0021 to replace the 18 parallel Overview reads with one backend-only aggregate. Verified that anonymous and signed-in client roles cannot execute it.
- The final local benchmark returned 401 without authentication, 403 for the candidate fixture, and 200 for the owner fixture. Overview took 401 ms on a miss and 3–4 ms on hits. Network and database load varied across runs.
- Checked numeric results in the 1, 7, 30 and 90 day previews. No missing counters on the final run. Backend tests passed 95/95. Refreshed the private local gallery at artifacts/MatchVerse-Admin-preview.html.

## 27 December 2026 | Admin navigation and interaction verification

- Added role-aware overview shortcuts and dashboard filters for published jobs and enabled sources. Replaced disproportionate report bars with formatted counts and period labels. Added section refresh times, role and settings search, status filters and audit details. Failed sources are identified separately from the active worker source.
- Preview opened 21 sections with 26 distinct read paths and no reported HTTP or UI errors. Verified report values for 1, 7, 30 and 90 days and the first 50 salary rows. Checked user, scheduler and content actions through confirmation without applying changes. Two isolated pages verified plan and offer publish, pause and resume. The sandbox denied-access and retry test simulated 403 responses. No payments, user messages or destructive actions were issued.
- Live worker read showed an Ashby job update statement timeout. Failure navigation was verified separately. This dashboard work does not resolve the ingestion timeout. No physical device was connected and authenticated production end-to-end testing remains outstanding.
- Android type checking, Expo lint, Metro bundle, 95 working-tree backend tests and the private gallery search and zoom checks passed. Dashboard sample was 466 ms uncached and 3-4 ms cached. Gallery includes 23 local screenshots. APK work remains paused.

## 2026-12-27 Admin review
- Opened 21/21 sections across resumed Playwright mobile web runs using a loopback owner fixture. Fixed test assumptions for SMTP status and draft identifiers / coupon fields. TypeScript and Expo lint passed.
- Current Supabase data via local API, default pages: 453 action instances, 50 successful job details, 403 intercepted mutation dispatches, zero missing routes. These include repeated row actions. Pay listed returned 50 salary rows on page one.
- Review now displays complete field values with separate labels and marks high-impact confirmation buttons red. Dismissed job details no longer reopen on late responses.
- Private 25-view gallery generated locally. Simulated writes and configuration signals do not verify server acceptance, production notifications, SMTP delivery or cross-device sync. Payment denial simulated. Native sharing, physical Android and signed-in production flows pending. No APK or changes to payments, jobs or sources in this review.
