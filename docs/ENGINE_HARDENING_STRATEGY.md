# Engine Hardening Strategy

**Status:** Proposed baseline  
**Operating model:** Hybrid autonomy with human governance  
**Applies to:** API, workers, web/mobile clients, PostgreSQL, knowledge services, CI/CD and production operations

## 1. Purpose
Keep TSRFarm secure, correct, observable, recoverable and maintainable throughout its lifecycle. Feature delivery is not progress if it weakens data integrity, tenant isolation, agronomy safety or operability.

## 2. Hardening domains
1. **Data integrity:** constraints, referential integrity, immutable migration history, transaction boundaries, idempotency and reconciliation.
2. **Tenant security:** authenticated membership resolution, server-side authorization, RLS, least privilege and cross-tenant negative tests.
3. **Application correctness:** domain boundaries, schema validation, typed contracts, deterministic business rules and error handling.
4. **Knowledge integrity:** source provenance, applicability, evidence grade, versioning, review and supersession.
5. **Operational reliability:** health checks, SLOs, alerts, backup/restore, incident response and capacity planning.
6. **Supply-chain security:** dependency inventory, vulnerability scanning, secret scanning, SBOM and controlled upgrades.
7. **Performance:** query plans, connection pools, queue latency, load tests and measured capacity.
8. **Change safety:** staging, migration rehearsal, regression suite, approval gates and rollback/forward-fix plans.

## 3. Hybrid autonomy policy
### Autonomous without production mutation
- Read-only health checks, metrics, log analysis and drift detection.
- Dependency and code vulnerability scans.
- Backup completion and restore-test verification.
- Knowledge-source discovery, extraction into quarantine and duplicate detection.
- Test execution, report generation and patch proposals in isolated branches/staging.

### Controlled automation
- Routine non-destructive maintenance in staging.
- Automated dependency pull requests with lockfile, changelog and test evidence.
- Knowledge document drafts and metadata enrichment.
- Reversible operational actions explicitly allowlisted in runbooks.

### Human approval required
- Production schema changes, destructive data operations and retention/deletion changes.
- Changes to authentication, authorization, tenant isolation, secrets, network exposure or encryption.
- Publication of high-impact agronomy guidance, pesticide/fertilizer rates or safety instructions.
- Production deployments, rollback decisions and changes to backup/RPO/RTO policy.
- Any repair that cannot prove scope, reversibility and successful verification.

AI agents must not possess unrestricted production credentials. Use separate identities, scoped permissions, short-lived credentials and auditable approvals.

## 4. Engineering gates
| Gate | Required evidence |
|---|---|
| G0 Design | ADR, threat/risk review, data ownership and acceptance criteria |
| G1 Schema | Migration applies from empty DB; constraints and RLS tests pass |
| G2 Application | Unit, integration, API contract and authorization tests pass |
| G3 Resilience | Retry/idempotency, queue recovery, backup and restore evidence |
| G4 Performance | Baseline and load/query evidence against agreed budgets |
| G5 Release | Staging smoke, migration plan, rollback/forward-fix plan, approvals |
| G6 Operate | Monitoring, alert ownership, runbook and post-release verification |

## 5. Severity and response
- **P0:** active data exposure, cross-tenant access, irreversible corruption or critical safety defect. Stop release; contain immediately.
- **P1:** major feature unavailable, failed recovery, serious integrity or security weakness. Block release until fixed or formally risk-accepted.
- **P2:** non-critical defect, degradation or maintenance debt. Prioritize in the next planned cycle.
- **P3:** minor usability or low-risk improvement. Backlog.

## 6. Continuous improvement loop
Observe → detect → classify → create evidence → propose change → isolated implementation → automated tests → human approval where required → staged release → verify → record outcome.

## 7. Required records
Maintain architecture decision records, migration ledger, audit events, dependency update PRs, vulnerability findings, incident reports, restore-test records, quality-gate results and knowledge publication history.

## 8. Definition of done
A change is done only when reviewed, tested, observable, documented, tenant-safe, reversible or supported by a documented forward recovery, and has no unresolved blocking finding.
