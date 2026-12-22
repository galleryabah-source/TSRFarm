# Engineering Quality Gates

## 1. Purpose
Make release readiness measurable and evidence-based. A green build alone is not a production-readiness decision.

## 2. Gates
| Gate | Scope | Mandatory evidence | Block condition |
|---|---|---|---|
| Q0 | Product/design | acceptance criteria, ADR, threat/data review | unclear ownership or high-risk design unresolved |
| Q1 | Schema/data | clean migration, upgrade path, constraints, RLS/tenant negative tests | migration failure, cross-tenant access, data-loss risk |
| Q2 | Code | lint, typecheck, unit and integration tests, coverage of changed logic | failed checks or unreviewed critical path |
| Q3 | Security | dependency/secret scans, authz tests, least privilege | critical/high unmitigated finding |
| Q4 | Reliability | retry/idempotency, queue recovery, health checks, backup/restore | duplicate mutation or unverified recovery |
| Q5 | Performance | query plan, load baseline, resource/cost budget | agreed latency/capacity budget breached |
| Q6 | Knowledge safety | citation, applicability, evidence level, review approval | high-risk claim lacks required approval |
| Q7 | Release | staging smoke, migration plan, rollback/forward fix, approvals | no accountable approval or recovery plan |
| Q8 | Operations | alert/runbook, owner, post-release verification | no operational ownership |

## 3. Required CI checks
As codebase grows, implement:
- formatting/lint and TypeScript typecheck;
- unit and integration tests;
- PostgreSQL migrations from empty DB and supported prior schema;
- RLS tests for every tenant-owned table, including absent context and connection reuse;
- authorization and API contract tests;
- dependency and secret scanning;
- knowledge schema/provenance validation;
- migration lint and schema drift check;
- build and staging smoke tests.

## 4. Evidence format
Each gate records commit SHA, workflow/run URL, test command, environment/version, result, timestamp, reviewer and exceptions. Exceptions require owner, expiry date and compensating controls. Never convert a failed check to pass by suppressing it without documented rationale.

## 5. Merge and release policy
Current work remains in a feature branch and draft PR; no merge to main is authorized by this document or by a green CI result alone.

## 6. Definition of release-ready
All applicable gates pass; no unresolved P0/P1 defects; database restore has been demonstrated; security and agronomy reviewers have approved relevant high-risk surfaces; rollback/forward-fix and incident ownership are documented.
