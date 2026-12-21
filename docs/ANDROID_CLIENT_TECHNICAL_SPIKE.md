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

## Decision gate

Choose the client with the best verified offline durability, device integration, maintainability and delivery speed—not the most attractive demo. If Capacitor meets field requirements with less duplicated UI, prefer reuse; if background execution, native storage or sensor integration is materially constrained, choose React Native.

## Exit evidence

A short comparison report with reproducible tests, APK artifacts, device matrix, measured performance, known limitations and a recommendation. No framework is adopted before this evidence is reviewed.


## Shared operational workflow dependency

The web planting-cycle screen now consumes the care-task, treatment, harvest and economics API slice. Android must reuse the same API contract and permission model; it must not implement a second business lifecycle.

The offline extension is specified in `docs/OFFLINE_OPERATIONS_SYNC_CONTRACT.md`. Until operation receipts, dependency ordering, payload-hash enforcement and crash-recovery tests exist on the server, only the currently supported observation operation may enter the offline outbox.
