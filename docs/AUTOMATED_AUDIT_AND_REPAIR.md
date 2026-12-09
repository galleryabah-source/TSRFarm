# Automated Audit and Repair Policy

## 1. Purpose
Use automation to find and remediate defects without giving autonomous agents unrestricted production authority.

## 2. Audit domains
- Source code: lint, typecheck, unit tests, dependency audit, secret scan and static analysis.
- Database: migration drift, constraints, RLS, grants, slow query patterns, backup/restore and integrity checks.
- Runtime: health, exceptions, latency, saturation, queue health and storage.
- Security: authentication/authorization, tenant boundaries, dependency vulnerabilities, configuration and exposure.
- Knowledge: source provenance, citations, review level, conflicting claims, stale regulatory content and unsafe numeric advice.
- Operations: runbooks, alert coverage, deployment history and recovery evidence.

## 3. Repair workflow
Finding → evidence bundle → severity/owner → reproducible test → repair proposal → isolated branch/PR → CI → human review → staging → approval → deployment → post-deployment verification.

A repair proposal includes affected components, root-cause hypothesis, exact diff, test coverage, risk, data migration impact, rollback/forward-fix plan and expected outcome.

## 4. Allowed automatic actions
- Restart an unhealthy stateless worker only under an approved bounded runbook.
- Retry idempotent jobs within configured limits.
- Open dependency update PRs.
- Generate code repair PRs and regression tests.
- Quarantine malformed or suspicious knowledge imports.
- Disable retrieval of a known withdrawn/unsafe knowledge revision through an approved emergency procedure, with audit record.
- Produce index recommendations; apply only in staging unless separately approved.

## 5. Prohibited autonomous actions
- Direct production SQL mutation or schema migration by an AI agent.
- Disabling RLS, weakening authorization or changing tenant ownership.
- Deleting operational, audit or knowledge history.
- Rotating or exposing secrets without controlled procedures.
- Publishing high-risk agronomy advice without required review.
- Deploying to production or changing retention/backup policy without approval.

## 6. Safety controls
Use short-lived least-privilege credentials, isolated execution, protected branches, mandatory CI, signed artifacts where available, policy checks, idempotency, rate limits and complete audit trails. Never execute untrusted code or documents in privileged environments.

## 7. Emergency handling
For active data exposure or integrity incident: contain access, preserve evidence, notify owner, restore safe service, verify scope, and perform root-cause analysis. Emergency actions still require a named accountable operator and post-incident review.

## 8. Success metrics
Mean time to detect/repair, repeat finding rate, escaped defect rate, false-positive rate, automated PR acceptance, rollback rate and percentage of repairs with reproducible tests.
