# Continuous Intelligence & Maintenance Strategy

**System name:** TSRFarm Continuous Intelligence & Maintenance Engine (CIME)  
**Autonomy:** Hybrid  
**Knowledge scope:** All crop groups  
**Timezone for schedules and reports:** Asia/Jakarta; persist event timestamps in UTC

## 1. Mission
CIME continuously monitors TSRFarm, maintains its technical and data foundations, discovers agricultural knowledge, and prepares safe improvements. It is an operational control plane, not an unrestricted self-modifying agent.

## 2. Capability domains
- System health and SLO monitoring.
- Database stewardship: backup, restore verification, integrity, capacity, index/query review and migration governance.
- Knowledge lifecycle: source discovery, ingestion, extraction, evidence review, versioning and publication.
- Security and supply-chain audit.
- Code quality and regression analysis.
- Controlled repair proposals and release evidence.
- Operator dashboard, notifications, approvals and immutable audit trail.

## 3. Logical architecture
Scheduler/event triggers → maintenance orchestrator → durable job queue → isolated workers → evidence store and findings → approval center → controlled deployment/publication adapters.

Workers are separated by capability and permission. Read-only scanners cannot write production. Knowledge ingestion writes only to quarantine/staging. Publication uses a separate narrowly scoped service. Production deployment uses CI/CD identities, not AI-agent credentials.

## 4. Core services
| Service | Responsibility | Default authority |
|---|---|---|
| Scheduler | Time/event triggers, missed-run recovery | Enqueue only |
| Orchestrator | Policy evaluation, deduplication, routing | Create jobs |
| System Monitor | API, DB, queue, storage, SLO checks | Read-only |
| Database Steward | Backup, restore, integrity and performance checks | Read-only; maintenance proposal |
| Knowledge Harvester | Discover and fetch approved sources | Quarantine write |
| Knowledge Curator | Extract, compare, classify and cite evidence | Draft write |
| Review & Publisher | Expert approval and version publication | Publish after approval |
| Security Auditor | Dependency, code, configuration and access scans | Read-only / PR proposal |
| Repair Worker | Reproduce issue, create patch branch and tests | Branch/staging only |
| Approval Center | Human decisions and policy exceptions | Approval record |
| Audit Ledger | Append-only record of actions and provenance | Append only |

## 5. Hybrid autonomy matrix
**Automatic:** monitoring, alerting, scans, scheduled backup checks, staging tests, source discovery, extraction drafts, duplicate detection and report generation.

**Controlled:** dependency update PRs, code repair PRs, staging migrations, index recommendations, knowledge revisions and non-destructive maintenance.

**Approval required:** production deployment, schema/data deletion, tenant/security changes, secret changes, retention changes, and publication of high-impact agronomy recommendations.

## 6. Scheduling baseline
| Job | Initial cadence | Trigger/notes |
|---|---|---|
| Liveness/readiness | 1 minute | Alert on consecutive failure |
| API/DB/queue SLI | 5 minutes | Threshold and burn-rate alerts |
| Backup status | After each backup; daily summary | Missing/failed backup alerts immediately |
| Data integrity checks | Daily | Non-destructive checks |
| DB capacity and slow query review | Daily | Trend and threshold alerts |
| Dependency/security scan | Daily | PR or incident on findings |
| Full access/RLS regression | Every CI change; scheduled weekly | Include negative tenant tests |
| Knowledge source discovery | Weekly | Per crop group/source registry |
| Knowledge freshness review | Monthly | Expiry/review-due queue |
| Restore rehearsal | Monthly initially | Isolated environment only |
| Full maintenance review | Monthly | Owner signs off risk and backlog |

Cadences are defaults. Tune to actual workload, risk, service objectives and source publication frequency.

## 7. Job execution contract
Every job has a job type, subject, scope, requester, schedule, idempotency key, policy version, attempt, lease, status, timestamps, output reference and correlation ID. Jobs must be idempotent, retry-bounded, observable and safe after worker restart. Use dead-letter handling and operator replay.

## 8. Failure handling
- Retry transient failures with bounded exponential backoff and jitter.
- Do not retry validation, authorization or policy failures blindly.
- Preserve failed payload metadata and evidence; redact secrets and personal data.
- Alert on stale jobs, queue age, repeated failures and dead-letter growth.
- Replays require idempotency and retain original correlation lineage.

## 9. Operational ownership
Assign a technical owner for platform health, a database owner, a security owner, and an agronomy editor/reviewer. A person may hold multiple roles initially, but approval separation must be maintained for high-impact changes.

## 10. Rollout
Start with read-only monitoring and audit reports. Add quarantine knowledge ingestion. Add PR-generating repairs. Only after evidence, controls and rollback have been demonstrated should narrowly allowlisted automation be considered.


## 11. Durable execution implementation gate

The platform schema already contains `maintenance_jobs`, `maintenance_findings`, `maintenance_approvals` and `maintenance_audit_events` (migration 0002). Treat `maintenance_jobs` as the canonical CIME job registry; do not introduce a parallel generic queue and do not repurpose offline-sync receipts/change-feed tables.

The current job record includes status, idempotency key, policy version, attempt/max_attempts, scheduled_at, lease_until, started_at, completed_at and result metadata. Before any worker is enabled, the execution protocol still needs explicit lease ownership and fencing, heartbeat, retry availability, structured failure state, cancellation semantics, claim authorization by job type, and concurrent stale-worker tests. A lease expiry by itself is not a stale-worker fence.

A separate transactional outbox is required only for durable external event delivery (notifications, PR requests, publication/deployment adapters). It must commit atomically with the state transition that emits the event, and consumers must be idempotent. The queue and outbox have distinct responsibilities.

See `docs/adr/0003-cime-durable-execution-and-outbox-security.md` for the proposed state machine, worker identities, privilege boundaries, outbox contract and CI acceptance tests. This remains design-only; no new migration or worker is authorized.
