# TSRFarm — Integration Audit & Acceleration Plan
## Audit date: 2026-12-22

## Executive assessment

TSRFarm has a substantial working foundation across tenant-scoped agriculture operations, web operations workspace, PostgreSQL knowledge governance, and CIME maintenance execution. The principal delivery risk is no longer a lack of isolated feature work; it is integration drift between parallel branches, incomplete authorization evidence, and two knowledge publication paths.

**Overall project completion remains 33%.** This is a conservative program-level estimate, not a weighted average of branch maturity or CI pass rates. Documentation, branch creation and isolated CI success do not independently increase functional completion.

## Current workstream assessment

| Workstream | Estimated maturity | Evidence / status | Critical remaining gates |
|---|---:|---|---|
| Core Agriculture | 78% | PR #32 has care tasks, treatment, harvest, ledger/economics, cancellation/activity history; exact-head CI previously green. | Complete route × role × method × object authorization matrix; cross-tenant/wrong-parent and no-side-effect probes; integrate migrations 0026 and 0028 in canonical order. |
| Web & Mobile | 70% | Web planting-cycle operations workspace exists; PR #33 defines an offline contract. Browser outbox currently accepts observation creation only. | Capacitor vs React Native POC; durable Android storage, background sync, camera/GPS, crash recovery and revocation tests; do not queue new operations offline yet. |
| Agronomy Intelligence | 65% | PostgreSQL knowledge catalog and evidence-readiness views exist; PR #34 has semantic fixes and new regression coverage in progress. | Verify latest CI; reconcile claim/revision governance with the existing crop_profiles-based published encyclopedia; editorial workflow and source curation remain incomplete. |
| CIME & Security | 78% | PR #29 provides tenant/RLS hardening and canonical worker identity/lease fencing; PR #35 migration guard passed three workflows. | Port PR #30 additive capabilities to PR #29 schema; route authorization coverage; live-target ACL certification; worker/outbox runtime and operational runbooks. |

Maturity estimates are directional engineering assessments. They are not test coverage, production readiness, or independently measured completion.

## Repository and CI evidence

### PR #29 — Security / canonical CIME base
- Draft/Open; branch `security/tenant-authorization-rls-audit`.
- Exact head `c9d35939a0487f032dddc0ff1b7add86b44e5244`.
- Database, API, Web and disposable staging PR workflows passed.
- This is the current canonical worker protocol: authenticated PostgreSQL `session_user`, lease generation fencing, and CIME migrations 0023–0025.
- The current security route inventory predates PR #32's expanded 45 route patterns. The inventories must be reconciled.

### PR #30 — CIME additive capabilities
- Draft/Open; branch `cime/durable-execution-foundation`; exact head `1a4cbc3a3b45ef990c51485d462bb93670ef1b35`.
- No exact-head PR-event workflow evidence was returned at audit time.
- Migration 0023/0024/0028 conflicts with PR #29 schema and worker identity protocol. Direct merge is blocked.
- Port dispatcher, heartbeat, idempotent enqueue, cooperative cancellation, approval consumption and inbox receipt one capability at a time. Keep `session_user` plus generation fencing authoritative; adapt outbox `aggregate_id text` and `attempt` semantics.

### PR #32 — Core Agriculture
- Draft/Open; exact head `259432c90812bf5122c17613ee36d4b6c96cde29`.
- Database, API, Web and disposable staging PR workflows passed on that exact head.
- Migration allocation: 0026 care/treatment/harvest/economics; 0028 cancellation/activity. The shared stream requires 0027 before 0028.
- Scenario tests exist, but exhaustive route × role × method × object coverage remains open.

### PR #33 — Web & Android
- Draft/Open; exact head `13495471b6bc732fd11b4ffbe138e251d0eaf41b`.
- Documentation-only spike; no Android framework has been selected.
- Browser outbox remains observation-only. Operational writes remain online-first.

### PR #34 — Agronomy Intelligence
- Draft/Open; branch `workstream/agronomy-intelligence`.
- Migration 0027's first implementation counted contradictory/contextual sources as positive evidence and allowed historical approvals to remain ready after adverse reviews.
- Corrective implementation now counts only active supporting links, applies claim validity windows, and makes adverse reviews invalidate previous approvals until a later approval. High-risk claims require a current R4 approval.
- Regression tests cover contradiction-only, mixed evidence, withdrawn source, validity window, adverse review freshness and R4 approval.
- Database checks passed on intermediate functional head `f339a39243d0c5b142c6399b7c17d529d4a0d2cc`; API/staging exact-head validation for the final branch head remains pending at audit time.
- Important architecture gap: `published_crop_encyclopedia` reads `crop_profiles`, while the new evidence views read `knowledge_claims/knowledge_revisions`. These are not yet one canonical publication/read model.

### PR #35 — Canonical migration ledger
- Draft/Open; branch `integration/canonical-migration-ledger`.
- Exact head `dfab7cba41c19764260ce07a92d100f5ac1d1dff`: Database, API and Local staging workflows all passed.
- The guard confirms the current 0001–0025 migration files are contiguous and all three runners use the same migration inventory/order.
- It does not yet validate the proposed integrated 0026–0034 stream.

## Blocking risks and decisions

1. **Migration authority:** PR #29 remains the CIME schema/worker source of truth. PR #30 is a source of additive features, not a replacement foundation.
2. **Single migration stream:** 0023–0025 PR #29; 0026 PR #32; 0027 PR #34 after semantic correction; 0028 PR #32; then port PR #30 capabilities into 0029–0034. Renumbering without SQL adaptation is prohibited.
3. **Authorization completeness:** route-registration inventory is not a permission matrix. Every route must be exercised by role, method, object ownership and tenant boundary, with denied-write side-effect assertions.
4. **Knowledge publication integrity:** claim/revision evidence readiness must govern the actual published encyclopedia read model, not sit beside a separate crop_profiles publication path indefinitely.
5. **Offline safety:** no care-task/treatment/harvest/ledger operation enters the client outbox until server receipt, operation allowlist, canonical hash, device binding and transaction atomicity are implemented.
6. **Production readiness:** disposable CI does not certify production ACLs, operational worker credentials, observability, backup/restore, or deployment safety.

## Acceleration plan — four parallel lanes

### Lane A — Core Agriculture
- Freeze lifecycle semantics and migration 0026/0028 contract.
- Build a generated authorization test matrix for all 45 routes × six roles, including foreign tenant, wrong parent and denied-write no-side-effect checks.
- Validate append-only treatment, harvest and ledger corrections; economics visibility by role.
- Deliverable: one complete operations acceptance suite with exact-head API/DB/staging evidence.

### Lane B — Web & Mobile
- Keep the current web operations workspace as the online-first reference client.
- Build the same small workflow in Capacitor and React Native against one API contract.
- Measure durable outbox recovery, background sync, camera/GPS, secure storage, startup/APK size and revocation behavior.
- Do not enable offline operation writes before server-side receipts and allowlist gates pass.
- Deliverable: measured framework decision plus Android POC and crash/replay test evidence.

### Lane C — Agronomy Intelligence
- Finish migration 0027 semantic regression and exact-head CI.
- Align the publication guard and evidence views with one canonical knowledge lifecycle.
- Define the mapping from approved claim/revision records to crop_profiles/public encyclopedia; avoid duplicate sources of truth.
- Deliverable: traceable source → claim → review → revision → published read model, usable without AI.

### Lane D — CIME & Security
- Preserve PR #29 worker authentication and fencing.
- Port PR #30 dispatcher/heartbeat/enqueue/cancellation/approval/inbox features in dependency order.
- Expand security route matrix to include the new operations routes.
- Add concurrency, stale lease, cancellation race, duplicate delivery and approval replay tests.
- Deliverable: one integrated CIME migration chain and exact-head DB/staging evidence; runtime principal provisioning remains a separate approval gate.

## Integration and release gates

No workstream is considered integration-ready until:
- migration-from-empty and upgrade rehearsal both pass;
- all three canonical runners apply identical ordered migrations;
- tenant RLS and runtime ACL tests pass;
- API role/object authorization matrix passes;
- offline duplicate/replay and crash-recovery tests pass for enabled operations;
- agronomy publication readiness matches the canonical published read model;
- CIME worker/outbox/approval/inbox concurrency tests pass;
- production ACL and operational runbook reviews are separately approved.

## Change control

All current PRs remain Draft/Open. No merge to `main`, production database mutation, production worker LOGIN principal, deployment, secret handling, paid service provisioning or IoT activation is authorized by this audit.

## Overall completion

**33% — unchanged.** The next justified increase requires integrated functional implementation and passing cross-workstream acceptance evidence, not more planning documents or isolated green workflows.
