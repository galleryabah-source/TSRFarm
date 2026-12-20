# Phase 2 — Product-owner Decision Register

**Status:** Decision proposal; no permission, data-governance, or agronomic policy is approved by this document.  
**Scope:** Care templates, care tasks, actual treatment records, harvest batches, and their offline lifecycle.  
**Baseline:** PR #31 — `feature/phase-2-care-lifecycle-contract`.  
**Decision authority:** Product owner.

## 1. Decision rules

1. Every `TBD` remains unresolved and must not be translated into application permissions, SQL grants, route behavior, seed data, or UI affordances.
2. Until an action is explicitly approved for a role, authorization must deny it.
3. Existing permissions (`farm:*`, `plot:*`, `cycle:*`, `observation:*`, `sync:*`, `device:manage`) must not be implicitly reused for Phase 2 actions.
4. This register does not approve farm-level assignment. Current authorization is tenant-wide; any narrower farm/plot scope requires a separate decision.
5. No agronomic schedule, treatment dose, target, interval, unit conversion, or withholding period may be inferred from this register.

## 2. Role × action decision matrix

Roles: `owner`, `admin`, `farm_manager`, `agronomist`, `field_worker`, `viewer`.

Legend: `TBD` = product-owner decision required. Replace only after explicit approval. This is intentionally not a default-deny implementation specification beyond the rule in Section 1.

| Domain action | owner | admin | farm_manager | agronomist | field_worker | viewer |
|---|---|---|---|---|---|---|
| Read care templates | TBD | TBD | TBD | TBD | TBD | TBD |
| Create/edit draft care templates | TBD | TBD | TBD | TBD | TBD | TBD |
| Publish/version care templates | TBD | TBD | TBD | TBD | TBD | TBD |
| Read care tasks | TBD | TBD | TBD | TBD | TBD | TBD |
| Create/schedule care tasks | TBD | TBD | TBD | TBD | TBD | TBD |
| Assign/reassign care tasks | TBD | TBD | TBD | TBD | TBD | TBD |
| Start care tasks | TBD | TBD | TBD | TBD | TBD | TBD |
| Complete care tasks | TBD | TBD | TBD | TBD | TBD | TBD |
| Skip/cancel care tasks | TBD | TBD | TBD | TBD | TBD | TBD |
| Correct care task history | TBD | TBD | TBD | TBD | TBD | TBD |
| Read actual treatment records | TBD | TBD | TBD | TBD | TBD | TBD |
| Record actual treatment | TBD | TBD | TBD | TBD | TBD | TBD |
| Correct treatment records | TBD | TBD | TBD | TBD | TBD | TBD |
| Read harvest batches | TBD | TBD | TBD | TBD | TBD | TBD |
| Record harvest batch | TBD | TBD | TBD | TBD | TBD | TBD |
| Correct/reverse harvest batch | TBD | TBD | TBD | TBD | TBD | TBD |
| Export Phase 2 records | TBD | TBD | TBD | TBD | TBD | TBD |

**Approval must specify** whether a role may perform each action, any separation-of-duty constraints, and whether the decision applies tenant-wide or to a separately approved scope. Read and write rights must be decided independently.

## 3. Care-template governance

Choose and define the intended ownership model:

- [ ] Tenant-owned templates only; each tenant manages its own catalogue.
- [ ] Platform-shared published templates, with tenant-specific copies/overrides.
- [ ] Hybrid model with explicit ownership and publication rules per template category.
- [ ] Other model (describe in the approval record).

Required decisions:
- Who may create drafts?
- Who may publish a version?
- Can a published version ever be edited, or only superseded?
- Can tenants copy, customize, archive, or delete their own templates?
- Are platform-shared templates read-only to tenants?
- What happens to tasks already referencing a superseded template version?

No shared-template table or publication privileges should be implemented before these decisions are approved.

## 4. Canonical quantity and unit policy

The following must be specified before treatment and harvest schema/API implementation:

- Canonical unit-code registry and ownership.
- Supported dimensions (mass, volume, count, area, length, time, and any others explicitly approved).
- Whether units are stored as entered, normalized, or both.
- Permitted conversion table and its authoritative source.
- Decimal precision, rounding mode, and overflow behavior.
- Rules for incompatible dimensions and unknown unit codes.
- Whether free-text units are prohibited or retained as an explicitly unnormalized observation.

Do not assume that fertilizer, pesticide, water, yield, or area units are interchangeable. Do not introduce implicit conversions.

## 5. Corrections, reversals, retention, and audit

Choose policy independently for each record family (care task, treatment, harvest):

- [ ] Append-only correction record referencing the original record.
- [ ] Reversal record followed by a replacement record.
- [ ] Controlled amendment with immutable before/after audit evidence.
- [ ] Other policy (describe).

Also decide:
- Who may correct or reverse each record?
- Is a reason code and free-text explanation mandatory?
- Can corrections be made after cycle closure?
- Retention duration and legal/business hold behavior.
- Export and deletion policy, including tenant termination.
- Whether any record may ever be physically deleted, and under what exceptional process.

No destructive or mutating correction model is approved by default.

## 6. Farm/plot scope and assignment

Current authorization is tenant-wide. Decide separately whether Phase 2 should remain tenant-wide or introduce farm/plot-level scope.

If narrower scope is desired, specify:
- Which roles can assign users to farms/plots.
- Whether assignment is required for reading, writing, or both.
- Behavior when assignments change while tasks are in progress.
- How offline devices enforce and refresh scope.
- Whether supervisors may override scope and how this is audited.

Do not silently change existing tenant-wide access behavior.

## 7. Offline and lifecycle policy decisions

Before enabling Phase 2 sync, decide:
- Which record types may be created/updated offline.
- Whether task completion, treatment, and harvest can be captured offline.
- Conflict policy for concurrent task transitions and corrections.
- Idempotency key lifetime and duplicate-payload behavior.
- Whether an offline correction can be submitted after the source record has changed.
- Required provenance: actor, device, client timestamp, server timestamp, and source operation.

Server-side authorization and tenant/object ownership remain authoritative on replay.

## 8. Approval record

Record each decision with:
- Decision ID and section.
- Approved value or explicit rejection.
- Scope and affected roles.
- Effective date.
- Decision owner.
- Any constraints, exceptions, or review date.

Until a decision is recorded, the corresponding implementation gate remains blocked. This document itself does not constitute approval.
