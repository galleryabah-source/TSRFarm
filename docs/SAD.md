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

RLS is defense in depth, not a replacement for backend authorization. Migration 0007 supports pre-tenant membership discovery using a transaction-local authenticated subject, applies self-scoped RLS to app_users, and makes runtime audit access append-only. The backend must set the subject only after validating the identity token; the GUC is not an authentication credential.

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

## 12. Continuous Intelligence & Maintenance Engine (CIME)

CIME is a platform control plane using hybrid autonomy. Scheduler/event triggers enqueue durable jobs; an orchestrator applies policy; isolated workers perform monitoring, database stewardship, knowledge discovery/ingestion, security scans and repair proposals. Findings and evidence flow to an approval center. Deployment and knowledge publication use narrowly scoped adapters.

### Trust boundaries
- Monitoring and audit workers are read-only.
- Knowledge ingestion can create candidate/quarantined records only.
- Curator workers may draft structured claims but cannot publish.
- Publisher requires qualifying review records and application-level authorization; database migration 0003 enforces minimum publication invariants.
- Repair workers work on isolated branches and staging, not production SQL.
- Production deployment, destructive data/schema changes and high-impact agronomy publication require human approval.

### Knowledge architecture
Global curated knowledge is separate from tenant operational records. Store source provenance, document version/checksum, atomic claims, applicability, evidence/risk class, source locators, review history and published revision. Retrieval filters by crop, variety, region, cultivation system, stage, validity and review status. Embeddings are optional derived indexes, never the authoritative record.

### Operations
Use durable idempotent jobs with bounded retries, leases, dead-letter handling and correlation IDs. Persist timestamps in UTC and use Asia/Jakarta for operator schedules/reports. Monitor API, PostgreSQL, queues, storage, knowledge freshness, security findings and AI/provider cost. See the CIME policy documents for cadence, authority and response requirements.


## 13. AI-independent encyclopedia runtime

The ordinary crop lookup path is deterministic: client → authenticated API → PostgreSQL published_crop_encyclopedia view → full-text/relational search → profile and source citations. It must not invoke an LLM. AI is an optional authoring/enrichment adapter, not a runtime dependency for browsing published plant knowledge.

Migration 0005 adds crop_profiles, crop_profile_sources and the published read view. Search uses PostgreSQL tsvector/GIN and common-name aliases. The initial client/API implementation must filter public requests to published profiles only. Editorial candidates are visible only to authorized curators.

AI provider failures are isolated from crop search and core farm workflows using separate adapters/queues, timeouts, circuit breakers and bounded retries. Optional mobile caching stores versioned published snapshots and last-sync metadata for field access. Database availability remains a separate dependency from AI availability.


## 14. Implemented API vertical slice (draft)

The first Node.js/TypeScript API package lives in `apps/api` and exposes process health, PostgreSQL readiness, published crop search and crop profile lookup. The encyclopedia routes read only from `published_crop_encyclopedia`, use parameterized SQL and PostgreSQL full-text search, and have no AI SDK/provider dependency. Migration 0006 adds verified source citation metadata to the read view.

This is a public read-only catalog slice, not the complete application API. Authentication, membership bootstrap, tenant-scoped farm/plot writes, least-privilege production roles, rate limiting, deployment and end-to-end AI-outage verification remain separate gates. Do not use migration-owner credentials for API traffic.

## 15. Core independence and continuous data intelligence

### Runtime independence
The core application must operate normally without IoT devices/MQTT, AI cloud providers, local or Offline AI models, weather providers, basemap tiles or external GIS services. These are optional adapters and independently deployable workers. Their timeout, outage, disabled state or missing credentials must not fail core farm, plot, crop-cycle, observation, care, harvest, inventory, finance, identity, audit or reporting workflows. Core write transactions must never synchronously wait for optional providers.

The deterministic runtime uses PostgreSQL/PostGIS, approved knowledge, domain rules and user-entered field data. UI/API contracts distinguish disabled, unavailable, stale and location-required states. Manual entry and last-known approved data remain available where appropriate.

### Continuous data and knowledge lifecycle
A continuous ingestion pipeline operates during development and after production release:
1. Discover/register source and license/usage constraints.
2. Fetch/import permitted documents, structured datasets and field data.
3. Preserve source metadata, retrieval timestamp, checksum and raw artifact only where permitted.
4. Extract candidate records/claims; normalize taxonomy, units, coordinates and time.
5. Validate schema, provenance, duplicates, applicability and quality.
6. Quarantine candidates and route risk-appropriate content for agronomy/domain review.
7. Publish immutable, versioned approved records transactionally.
8. Expose deterministic retrieval APIs to Core Engine; monitor freshness and supersede/withdraw stale or invalid records.
9. Capture field outcomes and feedback as new evidence, without silently rewriting historical records.

AI can assist steps 2–4 and analysis, but it cannot be required to execute steps 7–8 or serve approved knowledge at runtime. Generated content is never trusted or published solely because a model produced it. PostgreSQL is the canonical knowledge store; embeddings/search indexes are rebuildable derived artifacts.

### Weather and GIS persistence
Weather provider adapters collect bounded current-condition and forecast data for authorized farm/plot locations. PostgreSQL stores normalized snapshots, immutable forecast runs/periods, source/provider attribution, coordinates, timezone, units, valid/retrieval times, model/run metadata, normalization version and payload hash. PostGIS remains authoritative for farm/plot geometry and spatial queries. GIS layer metadata records source, resolution, units, valid time, retrieval time, attribution and stale state. External tile/raster layers are optional; point forecasts must not be presented as spatially varying measurements.

All tenant-owned weather and spatial records require tenant-composite relationships, FORCE RLS, least-privilege grants, audit and cross-tenant tests. Provider failures update ingestion health/retry state but do not invalidate last-known snapshots or block core operations.

