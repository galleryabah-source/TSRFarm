# System Architecture Document (SAD)

**Version:** 0.1 — Draft  
**Architecture:** Modular monolith with asynchronous workers

## 1. Goals
- Maintainable commercial SaaS foundation.
- Strong tenant isolation.
- Shared APIs for web and Android.
- Offline field capture.
- Provider-independent adapters for AI, IoT, weather and payments.
- Independent scaling for background workloads.

## 2. Recommended stack
| Layer | Recommendation |
|---|---|
| Web | Next.js + TypeScript |
| Android | React Native or Capacitor; choose after offline UX spike |
| Backend | Node.js + TypeScript |
| API | REST + OpenAPI |
| Validation | Zod or equivalent |
| ORM/query | Drizzle ORM; explicit SQL for critical policies |
| Database | PostgreSQL |
| Geospatial | PostGIS when needed |
| Vector retrieval | pgvector when RAG is introduced |
| Cache/jobs | Redis + BullMQ |
| Media | S3-compatible object storage |
| IoT | MQTT broker |
| Realtime | SSE/WebSocket where justified |
| Deployment | Docker |
| Edge | Caddy/Nginx or managed edge proxy |

Validate stack decisions against team skills, hosting cost, device support and offline requirements before coding.

## 3. Logical components
**Clients:** web operations console, Android field app, shared API contracts, SQLite offline store, media upload queue.

**API modules:** identity/tenancy, farm/plot, crop catalog, planting cycles, observations/media, care/treatment, harvest/economics, billing/entitlements, audit/reporting.

**Workers:** AI inference, image processing, weather ingestion, IoT processing, notifications, scheduled care generation, exports and analytics.

**Adapters:** AI provider, weather provider, object storage, email/push, payment provider, MQTT broker.

## 4. Data flow
### Online
Client → edge → authentication → tenant membership resolution → resource permission check → transaction with tenant context → PostgreSQL.

### Offline synchronization
1. Client creates UUID and idempotency key.
2. Mutation enters a local SQLite outbox.
3. Sync worker submits dependency-aware batches.
4. Server revalidates user, tenant membership and resource access.
5. Server applies mutation transactionally.
6. Server returns canonical IDs, versions and sync cursor.
7. Client acknowledges and reconciles.
8. Conflicts use explicit domain-specific rules.

Do not trust client-supplied tenant_id for authorization. Avoid global last-write-wins. Observations should normally be append-only; mutable entities need version checks or explicit merges.

## 5. Multi-tenant architecture
Initial model: shared PostgreSQL database/schema with tenant_id on tenant-owned rows.

Defense in depth:
- Server derives tenant context from verified membership.
- Every query is tenant scoped.
- Composite foreign keys prevent cross-tenant relations.
- RLS protects tenant-owned tables.
- Runtime DB role must not own protected tables or have BYPASSRLS.
- Set tenant context transaction-locally and fail closed if absent.
- Test connection-pool reuse, missing context, background jobs, exports and admin paths.

RLS is defense in depth, not a replacement for backend authorization.

## 6. AI architecture
AI requests are asynchronous jobs:
1. Validate authorization, crop-cycle context and media.
2. Store asset and checksum.
3. Create job/outbox event in the same transaction.
4. Worker creates safe derivatives and calls provider.
5. Persist model/version, output, uncertainty and retrieved references.
6. Validate schema and safety.
7. Notify user; route uncertain/high-impact results for expert review.

Use provider adapters, tenant quotas, cost controls, retry limits and appropriate data minimization.

## 7. Agronomy knowledge
Store source title, publisher, publication/retrieval date, crop/variety/region/system applicability, evidence category, review state, effective/superseded date, citation locator, and reviewer. RAG responses must expose sources and uncertainty. Do not generate unverified numeric fertilizer or pesticide doses.

## 8. IoT architecture
Device → authenticated MQTT broker → ingestion worker → validation/unit normalization → telemetry storage → rules/alerts → dashboard.

Each device requires stable identity, tenant ownership, rotated/revocable credentials, plot assignment history, metric/unit schema, calibration, health state, and duplicate/out-of-order handling.

## 9. Storage
- PostgreSQL: transactional and relational records.
- PostGIS: plot boundaries and spatial queries.
- pgvector: curated knowledge retrieval, if needed.
- Object storage: photos/documents.
- Redis: cache and jobs.
- Partition telemetry by time when volume justifies it.
- Back up database and media independently.

## 10. Deployment
Initial Docker Compose services may include web, API, worker, scheduler, PostgreSQL or managed DB, Redis, reverse proxy, observability, and MQTT when IoT is introduced.

Do not publicly expose database, cache, or broker administration ports. Use private networking, TLS, secrets, health checks, persistent storage, resource limits and tested backup/restore.

## 11. Reliability and observability
Monitor API latency/errors, DB pool/slow queries, queue depth/age/retries, AI cost and failure rate, sync conflict rate, sensor ingestion delay, storage growth and backup status. Define RPO/RTO with customers and infrastructure constraints.