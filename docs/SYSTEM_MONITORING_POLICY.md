# System Monitoring Policy

## 1. Objectives
Detect availability, integrity, security and performance problems early; provide actionable alerts with ownership and runbooks. Monitoring must not expose secrets or unnecessary personal data.

## 2. Signals
| Layer | Signals |
|---|---|
| API | availability, p50/p95/p99 latency, 4xx/5xx rate, saturation |
| PostgreSQL | availability, connections/pool wait, replication/backup status if applicable, locks, deadlocks, slow queries, storage, bloat trend |
| Queue/workers | depth, oldest job age, retries, dead letters, worker heartbeat and processing duration |
| Knowledge pipeline | source fetch failures, ingestion age, quarantine backlog, review backlog, index freshness |
| Security | failed authentication trends, privilege drift, RLS test status, vulnerable dependencies, secret scan findings |
| Storage | object count/size, failed uploads, checksum mismatch, retention and backup status |
| Client sync | success rate, conflict rate, retry backlog and stale cursor |
| Cost | AI spend, storage growth, provider spend and cost per tenant/job |

## 3. Alert policy
Every alert has severity, owner, runbook, threshold/window, deduplication key and escalation route. Page only for actionable urgent conditions. Use multi-window/burn-rate alerts for SLOs; avoid alerting on single transient failures.

Suggested initial alerts:
- API readiness fails repeatedly.
- Database unavailable or connection pool exhausted.
- Backup missing/failed or restore verification fails.
- Queue oldest-job age exceeds service-specific threshold.
- Dead-letter count grows persistently.
- Storage approaches configured capacity.
- Cross-tenant authorization/RLS regression.
- Critical vulnerability or secret exposure.
- High-risk knowledge publication bypass or stale regulatory content.

Thresholds must be baselined from real traffic before production enforcement.

## 4. SLOs
Define service-level indicators and objectives before promising availability. Initial candidate indicators: API availability, request latency, successful writes, job completion age, sync success, backup success and restore test success. Product owner and infrastructure owner approve target values and error budgets.

## 5. Privacy and security
Redact credentials, tokens, passwords, raw personal data and sensitive farm data from logs. Use correlation IDs, not secrets. Restrict dashboards and retention. Audit access to logs and operational consoles.

## 6. Operational cadence
Daily automated summary; weekly engineering review of incidents, SLOs and recurring findings; monthly capacity, restore and alert-quality review. Every incident receives severity, timeline, impact, root cause, remediation and follow-up actions.
