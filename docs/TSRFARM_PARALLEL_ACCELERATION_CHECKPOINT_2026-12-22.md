# TSRFarm parallel acceleration checkpoint — 2026-12-22

This checkpoint records verified repository evidence after the latest parallel work. It does not authorize merging, production migration or deployment.

## Exact-head status

| Workstream / PR | Head | Verification |
|---|---|---|
| Security / PR #29 | `755bdbd7147221eb58d29ad50ca7f06560aff4a7` | Database #1543, Web #287, staging #705, API #1024 — all PASS |
| Core Agriculture / PR #32 | `729cd2c3d69945e6b20457daa7f9c71215ec6883` | Database #1549, Web #289, staging #711, API #1030 — all PASS |
| Web & Mobile / PR #33 | `70afeffa2747a28d67763a9179c4ea52394b1ac7` | Android spike measurement protocol updated; no exact-head workflow evidence returned |
| Agronomy / PR #34 | `b345872d2be99f70efc886e9db7c6d35b4a6af20` | Database push #1541 — PASS; other exact-head workflows not established |
| Migration ledger / PR #35 | `2d581e175d225c7ebee6549266c9648459bc26cd` | Database #1550, API #1031, staging #712 — PASS; Web workflow not verified |
| Dashboard UI / PR #36 | `9074e72d94e501deace8391086d5c73bed2db499` | Web #283 — PASS; database workflow not verified |
| CIME additive source / PR #30 | `1a4cbc3a3b45ef990c51485d462bb93670ef1b35` | No exact-head PR workflow evidence returned |

## Lane A — Core Agriculture

The previous local-staging failure on PR #32 was caused by a test fixture inserting a second plot without transaction-local tenant context. The fixture now opens a transaction, sets `app.tenant_id`, inserts the plot and commits. The wrong-parent treatment test verifies rejection and absence of treatment/audit side effects. A further hardening change validates care-task, treatment and harvest ledger sources against the exact planting cycle before insert; a same-tenant wrong-cycle harvest regression verifies rejection and no ledger/audit side effects. All four workflows passed on exact head `729cd2c...`.

Remaining: complete six-role × route × object authorization coverage; add wrong-parent/foreign-tenant and denied-write no-side-effect probes for every write family; verify append-only correction semantics and economics role access.

## Lane B — Web & Mobile

The web dashboard foundation is present and its exact Web workflow passed on PR #36. Engineering delivery progress remains a private platform-level feature contract, not an implemented UI. PR #33 remains a technical spike: framework selection is not justified until a matched Capacitor/React Native vertical slice measures durable offline queue, process-death recovery, camera/GPS, secure storage, revocation and sync replay.

No additional operation type should be enabled for offline writes until the server-side receipt, allowlist, canonical payload hash, device binding and atomic processing gates exist.

## Lane C — Agronomy Intelligence

PR #34 now documents a verified architecture gap: crop API delivery reads `published_crop_encyclopedia` over `crop_profiles`, while evidence readiness is derived from `knowledge_claims` and `knowledge_revisions`. There is no explicit topic-to-profile or revision-to-profile mapping. The nullable `knowledge_claims.crop_id` cannot safely infer one.

Do not implement an automatic backfill or replace the crop API view until mapping semantics, multiple-topic aggregation, variety/stage applicability, revision precedence and invalidation rules are approved.

## Lane D — CIME & Security

PR #29 remains the canonical worker identity and lease-fencing base: PostgreSQL `session_user` plus lease generation. PR #30 remains an additive feature source only; its UUID aggregate IDs, caller-supplied worker IDs and token-only lease model must not be copied unchanged.

The security branch now has `docs/ROUTE_AUTHORIZATION_MATRIX_CURRENT_2026-12-22.md`, reconciling the old 31-route inventory with the current 45-route Core Agriculture contract. The 14 new operation routes remain open for full authorization acceptance.

Migration allocation remains:
- 0023–0025: PR #29 canonical CIME base.
- 0026: PR #32 agriculture operations.
- 0027: PR #34 evidence readiness.
- 0028: PR #32 care-task cancellation/activity.
- 0029–0034: carefully adapted PR #30 additive capabilities.

## Overall completion

**33% — unchanged.** The four PR #32 workflows passing is meaningful branch-level evidence, but it does not prove cross-branch integration, the full route matrix, Android acceptance, unified publication projection or operational CIME readiness.

## Next execution order

1. Keep PR #32 exact-head green and extend the adversarial operation matrix.
2. Add migration-order integration checks for 0026–0028 against the canonical 0023–0025 base.
3. Define and approve crop/topic/revision mapping before publication implementation.
4. Start matched Android vertical-slice measurements; preserve observation-only offline writes.
5. Port PR #30 features one at a time to the canonical CIME contract and run concurrency/failure-injection tests.
6. Run empty-database and upgrade rehearsals on a single integration branch before any merge decision.

## Web & Mobile spike measurement update

PR #33 now defines a reproducible, matched-device comparison protocol for Capacitor and React Native. It requires the same API, fixture, account, Android device and network profile; three cold-start and offline-recovery trials; release-build comparisons; and evidence for queue durability after force-stop/reboot, idempotency, device revocation, camera/GPS, startup, memory, storage, battery/network and implementation effort. Unmeasured capabilities must remain explicitly not measured. No framework is selected by this document. Exact-head CI evidence has not been returned for the documentation-only commit.
