# HPP Engine Activation Gate

- **Status:** Hard gate specification — NOT APPROVED
- **Applies to:** Any future HPP calculation, costing run, export or publication path
- **Related:** ADR-0002 and PRODUCTION_COSTING_POLICY_DECISION_MATRIX.md

## Non-negotiable runtime state

Until every gate below is evidenced and approved, HPP calculation and publication must remain disabled. The policy registry's `approved` status means only that its metadata version is locked. It is not an accounting sign-off, a costing-run approval, or permission to calculate unit HPP.

## Activation gates

| Gate | Required evidence | Failure behavior |
|---|---|---|
| G1 — Owner decision | Product-owner approval of the completed decision matrix revision, approver identity and timestamp | Keep HPP disabled |
| G2 — Accounting review | Accounting reviewer approval of eligible categories, allocation methods, joint-cost treatment, period boundaries, currency and rounding | Keep HPP disabled |
| G3 — Rule completeness | Every eligible category maps to an approved, versioned policy rule with method-compatible denominator and unit | Mark policy incomplete; block calculation |
| G4 — Source integrity | Exact tenant-scoped ledger and operational source IDs; no inferred links, duplicates or missing evidence | Block affected run |
| G5 — Denominator integrity | Positive, compatible, provenance-backed denominator values with explicit unit; no silent conversion | Block affected allocation |
| G6 — Financial reconciliation | Per-currency cost bridge reconciles eligible = direct + allocated + unallocated + excluded; output assignment reconciles | Block publication |
| G7 — Authorization and audit | Explicit finance calculation permission, distinct publication reviewer authority, immutable audit trail and request correlation | Deny action |
| G8 — Reproducibility | Immutable source-set digest, policy version, calculation version, deterministic rounding and snapshot identity | Block publication |
| G9 — Verification | Migration replay, RLS/tenant isolation, API authorization, concurrency/idempotency, regression and end-to-end evidence | Do not enable release flag |

## Required runtime contract

A future activation service must return a structured readiness result with:

- `hppEnabled: false` until all mandatory gates pass.
- `status: "blocked" | "ready"`.
- Stable blocker codes, not only human-readable messages.
- Policy version and decision-matrix revision identifiers.
- Evidence references and approver identities for G1/G2.
- A server-side decision; the client must never determine readiness.
- Fail-closed behavior when evidence is missing, stale, inaccessible or inconsistent.

The HPP calculation and publication handlers must independently enforce the same server-side gate. Hiding a UI button is not an authorization control.

## Terminology contract

- **Registry draft:** editable policy metadata.
- **Registry approved:** metadata version is locked and immutable.
- **Accounting approved:** owner and accounting reviewer have approved the decision matrix and supporting evidence.
- **HPP ready:** every activation gate has passed for the requested tenant, cycle, period, currency and policy version.
- **HPP published:** an immutable costing snapshot has been explicitly reviewed and published.

These states must never be collapsed into one `approved` flag.

## Current state

All approval evidence is pending. No costing-run or HPP publication engine is implemented. Therefore:

- HPP remains disabled.
- Existing ledger-backed cycle profitability and cost traceability remain unchanged.
- Registry approval may lock metadata only.
- No migration, seed data or client action may mark G1/G2 complete without recorded evidence.
