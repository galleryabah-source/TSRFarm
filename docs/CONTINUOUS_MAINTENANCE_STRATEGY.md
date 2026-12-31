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

The platform schema contains `maintenance_jobs`, `maintenance_findings`, `maintenance_approvals` and `maintenance_audit_events` (migration 0002). Treat `maintenance_jobs` as the canonical CIME job registry; do not introduce a parallel generic maintenance-job queue and do not repurpose offline-sync receipts/change-feed tables.

The maintenance-job protocol and the transactional outbox are distinct. The former coordinates internal maintenance jobs; the latter durably delivers allowlisted external events. The outbox must commit atomically with the business transition that emits the event, and consumers must be idempotent.

### 11.1 Implemented outbox delivery slice — branch evidence

The following capabilities are now implemented on the isolated feature branch and covered by disposable PostgreSQL CI: fenced outbox claim/ACK/fail, bounded retry and dead-letter, one transactional `care_task.completed` producer, capability-separated worker and consumer runtimes, authenticated HTTP delivery, consumer inbox/receipt persistence, replay idempotency, response-loss recovery, restart recovery, reconciliation and read-only operational metrics.

Evidence is recorded in `docs/adr/0003-cime-durable-execution-and-outbox-security.md` and `docs/CIME_IMPLEMENTATION_EVIDENCE_2026-12-29.md`. At commit `900e10dbc955ad0b45533efd3ce98da27e4c4185`, all registered database, API and local staging workflows passed. This is isolated branch/CI evidence, not production acceptance.

### 11.2 Remaining maintenance-job and production gates

Do not infer that the full CIME scheduler/orchestrator or every capability worker is complete from the outbox slice. Remaining work includes job-type routing and policy enforcement across the broader maintenance job registry, scheduler/missed-run recovery, operational dashboards and alert routing, production secret lifecycle and deployment topology, backup/restore evidence, service SLOs, runbooks and ownership. Additional event types require separate schema, permission, idempotency and rollback tests.

Production deployment, production schema/data changes, secret changes and autonomous production mutation remain approval-gated.
