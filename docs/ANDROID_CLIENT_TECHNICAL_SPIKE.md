# Android Client — Technical Spike

## Decision status

**Not selected yet.** The current repository has a Next.js web application and a browser IndexedDB sync client. It does not yet contain a complete Android application. Select React Native or Capacitor only after a time-boxed proof of concept against the same API and offline-sync contract.

## Candidate comparison

| Criterion | Capacitor | React Native |
|---|---|---|
| Reuse current React/web UI | High | Low to medium |
| Native device integration | Plugin-based | Native-first |
| Offline IndexedDB reuse | Strong on web runtime; validate Android WebView behavior | Requires SQLite/native storage adapter |
| Camera/GPS/background sync | Validate plugin and OS behavior | Mature native APIs; more implementation |
| UI consistency | Shared web components | Separate native components |
| Long-term native UX | WebView constraints | Stronger native control |

## Spike scope (two working days)

Build the same small vertical slice in both candidates where practical:
1. OIDC sign-in and token refresh through the existing identity contract.
2. Select tenant and display farm/plot/cycle data.
3. Capture one observation with photo metadata and GPS coordinates.
4. Persist offline, close/reopen app, and verify queue durability.
5. Sync when online with idempotency and tenant/device scoping.
6. Handle expired token, revoked device, conflict and retry.
7. Measure APK size, cold start, memory, battery impact and implementation effort.

## Non-negotiable architecture

- Node/Fastify API remains the canonical business boundary.
- PostgreSQL remains the canonical source of truth.
- Mobile client must not connect directly to PostgreSQL or Supabase Data API.
- Offline outbox key is tenant + device + operation ID.
- Server revalidates tenant membership, role, object ownership and device identity on every sync.
- Local storage is encrypted where platform support permits; tokens and device credentials must never be written to logs.
- Sync is at-least-once delivery with server-side idempotency, not a claim of exactly-once transport.

## Reproducible measurement protocol

Run both candidates against the same API deployment, seeded tenant/farm/plot/cycle fixture, test account and physical Android device. Record Android OS version, device model, RAM, storage state, network profile and build toolchain so results can be reproduced.

For each candidate, execute at least three cold-start trials and three offline-recovery trials. Keep debug and release measurements separate; use release builds for APK and startup comparisons.

| Dimension | Measurement | Required evidence |
|---|---|---|
| Authentication | Sign-in, refresh, expiry and revoked-session outcomes | Timestamped test log with secrets redacted |
| Offline durability | Enqueue observation, force-stop process, reboot/reopen, inspect pending operation | Before/after queue identifiers and server receipt |
| Sync correctness | Same operation replayed; same mutation ID with changed payload; revoked device | Server response, row count and audit/receipt count |
| Camera/GPS | Permission grant/deny, capture metadata, location unavailable | Device log and stored observation metadata |
| Startup | Cold-start duration across three release trials | Raw measurements and median |
| Memory | Peak and steady-state memory during capture and sync | Android profiler export |
| Storage | Queue persistence and encrypted-storage behavior | Storage inspection; no secrets or raw tokens |
| Battery/network | Fixed-duration capture + retry scenario on the same network profile | Battery delta and network transfer totals |
| Delivery effort | Engineering hours to complete the identical vertical slice | Task log and known workaround list |
| Reliability | Crash/reopen, intermittent connectivity and duplicate delivery | Reproduction steps and pass/fail evidence |

Do not compare a debug build of one candidate with a release build of the other. Do not infer battery or background reliability from emulator-only tests. If a capability cannot be measured on the available device, mark it **not measured**, not PASS.

### Decision record

The comparison report must include:
- exact source commit and dependency versions for each candidate;
- device/OS/network test environment;
- raw measurements, median and trial count;
- failed cases and workarounds, not only successful demonstrations;
- offline data-loss and duplicate-write evidence;
- security findings and remaining platform limitations;
- total implementation and maintenance implications.

Framework selection remains a product/engineering decision after reviewing this evidence. A faster demo is not sufficient if durable queue recovery, revocation or secure storage is weaker.

## Decision gate

Choose the client with the best verified offline durability, device integration, maintainability and delivery speed—not the most attractive demo. If Capacitor meets field requirements with less duplicated UI, prefer reuse; if background execution, native storage or sensor integration is materially constrained, choose React Native.

## Exit evidence

A short comparison report with reproducible tests, APK artifacts, device matrix, measured performance, known limitations and a recommendation. No framework is adopted before this evidence is reviewed.


## Shared operational workflow dependency

The web planting-cycle screen now consumes the care-task, treatment, harvest and economics API slice. Android must reuse the same API contract and permission model; it must not implement a second business lifecycle.

The offline extension is specified in `docs/OFFLINE_OPERATIONS_SYNC_CONTRACT.md`. Until operation receipts, dependency ordering, payload-hash enforcement and crash-recovery tests exist on the server, only the currently supported observation operation may enter the offline outbox.
