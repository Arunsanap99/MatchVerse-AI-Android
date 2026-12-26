# MatchVerse internal release 0043

## 26 December 2026

[Internal arm64 APK](releases/MatchVerse-0043-arm64-internal.apk) for ai.matchverse.careers, version 1.0.0, Android code 9. The v2 signature matches the Android debug signer used for 0042. Internal QA only.

SHA-256 D55866965DD1CE0E4789C106A5C8501ADEE3B80E47D52FD4CEB2E96B0E346A86

### Verified

- Git commit 3b47bb3. Render returned HTTP 200 and phase 0043. Requests without a session returned 401 on scans/control, releases and hiredoor/status.
- 73 backend tests passed. Loopback Admin read tests used a test identity with live Supabase data. Mobile lint, TypeScript and Gradle release assembly passed. The compiled bundle includes the updated Admin overview, worker status and Render endpoint.
- The Windows sign-in task uses the current account. A manual Windows worker advertised a two-minute Supabase lease. The existing scan_control row persists pending sources and supports stop, retry and scheduling. The schedule is enabled every 180 minutes. A previous Windows process still owned the running batch during inspection. Older workers appear as server in the lease classification.
- At the 12:48 IST checkpoint, three of 25 enabled sources had completed. Arbeitnow inserted 117 jobs and updated 180. Ashby updated 3270 with zero errors, Breezy updated three. Greenhouse was running. These are partial run totals. The old process was running before the new retry code, so this does not establish that retries fixed the timeout.
- The API now checks provider credentials separately from adapter availability. Restricted HireDoor access is blocked at the direct discovery route. No new HireDoor fetch. Of 336 leads labelled missing board, nine have a registered board, 13 have an exact employer name elsewhere in the catalog and 314 lack an exact match. No extra 46 records recovered. One other saved lead had low confidence. Local reports are under artifacts and excluded from Git.
- Private resumes bucket, public campaign-media bucket. Anonymous resume listing returned zero entries. The existing pre-0010 snapshot contains 126 sources, one scheduler row and one promotion. Supabase REST did not expose migration history. No schema changes or payment activation.
- Support contact remains in Help & Support. Admin uses the compact terminal with shared scan history, revision-safe refresh and clearer update messages.

### Open checks

A full recovery backup, migration ledger and all storage policies still require database access. The APK update lookup returned no published version. No APK was published through the update service. Testing authenticated Android actions through Render, the physical installation, the update installer and every dashboard button requires the Motorola and a valid Admin session. ADB found no connected device. Verify automatic startup after a real sign-in. Seven additional APIs lack provider keys. Restricted providers remain disabled pending permission.
