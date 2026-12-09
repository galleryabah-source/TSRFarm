# Database Maintenance and Stewardship Policy

## 1. Non-negotiable controls
- PostgreSQL migration history is immutable after shared application.
- Production schema changes are reviewed migrations, never ad hoc agent SQL.
- Backups are not considered valid until restore is tested.
- Runtime roles are least privilege and never own protected tables or bypass RLS.
- Tenant context is derived from authenticated membership and set transaction-locally.
- Knowledge and audit history are versioned; no silent overwrite.
- Every maintenance action is observable and attributable.

## 2. Daily checks
Check database reachability, connection saturation, failed jobs, disk growth, backup completion, failed backup alerts, deadlocks, replication health if configured, migration state and integrity anomalies. Use read-only queries by default.

## 3. Weekly checks
Review slow query trends and query plans, index usage, table growth, vacuum/analyze health, queue/outbox backlog, RLS and permission regression, source ingestion quality and retention warnings.

## 4. Monthly checks
Perform isolated restore rehearsal, capacity forecast, privilege review, migration rehearsal against a production-like copy, retention review and maintenance report. Record duration and recovery evidence.

## 5. Backup and recovery
Define RPO/RTO per environment and business criticality. Back up PostgreSQL and object storage independently, encrypt backups, restrict access, monitor age and completion, and periodically restore to an isolated environment. Never test restore over production. Document point-in-time recovery and key dependencies.

## 6. Schema change protocol
1. ADR and schema proposal.
2. Expand/contract plan for rolling deployments.
3. Migration applies from empty DB and supported prior schema.
4. Constraint, RLS, data migration and rollback/forward-fix tests.
5. Backup verification and maintenance window assessment.
6. Human approval and controlled deployment.
7. Post-deployment validation and migration ledger update.

## 7. Data quality and reconciliation
Use explicit invariants and non-destructive reports. Reconciliation identifies missing references, invalid units, impossible lifecycle transitions, duplicate external identifiers and orphaned object references. Corrective writes require a reviewed repair plan and before/after evidence.

## 8. Knowledge data stewardship
Separate global curated knowledge from tenant operational data. Knowledge imports land in quarantine. Approved revisions are immutable and cited. Derived chunks/embeddings are rebuildable. Deletion requests and source license constraints are handled through documented retention rules.

## 9. Database roles
Separate migration owner, application runtime, read-only monitoring, knowledge ingestion, knowledge publisher and backup operator. Do not share credentials across workers. Grant only minimum table/sequence/function access required.
