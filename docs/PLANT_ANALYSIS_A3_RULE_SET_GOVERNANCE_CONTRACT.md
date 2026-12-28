# Plant Analysis A3 — Versioned Rule-Set Governance Contract

**Status:** Draft; requires product-owner, security and qualified agronomy review.
**Dependency:** A3 read-only integration contract in PR #236.
**Boundary:** Governance specification only. No schema migration or runtime rule publication is included.

## 1. Purpose

Define how crop-specific diagnostic rule sets are authored, reviewed, approved, published, withdrawn and selected for deterministic A3 evaluation. A3 must never execute arbitrary rule objects supplied by a client or unreviewed content from the knowledge base.

The governance system is separate from the approved knowledge projection. A2 governs source claims and their applicability; A3 rule governance governs the executable, structured interpretation of those claims. Approval in A2 does not automatically publish an A3 rule.

## 2. Canonical entities

The future persistence model must represent these concepts (final table names and keys require schema review):

- **Rule set:** stable code, domain/crop scope, jurisdiction, semantic version, lifecycle status, effective interval, content hash and publication metadata.
- **Rule set revision:** immutable snapshot of structured rules and applicability metadata; every edit creates a new revision.
- **Rule:** stable rule code, cause code/category, label, exact applicability dimensions, required/supporting/contradicting conditions, strength ordinal, risk class and source references.
- **Rule source reference:** approved A2 claim ID and exact revision ID, citation/provenance, and the rationale for translating the claim into a deterministic condition.
- **Review decision:** reviewer identity, authorized role, decision, review level, timestamp, rationale and revision hash reviewed.
- **Fixture suite:** versioned synthetic or expert-reviewed inputs with expected deterministic outcomes and fixture provenance.
- **Publication event:** atomic record of the exact approved revision/hash, publisher, effective interval and audit event.

Use tenant-independent global governance only if the product-owner explicitly chooses a centrally curated rule catalog. Tenant-specific custom diagnostic rules must remain disabled until a separate trust, review, and cross-tenant isolation model is approved.

## 3. Lifecycle and immutability

Allowed lifecycle:

`draft → submitted → approved → published → withdrawn | superseded`

- Draft revisions are editable only by authorized authors.
- Submission freezes the submitted revision hash.
- Review decisions bind to that exact hash. Any content change invalidates prior review and creates a new revision.
- Publication is an atomic transition that verifies all required reviews, source references, fixture results, effective dates and hash integrity.
- Published revisions are immutable. Corrections create a new revision and require a new review.
- Withdrawal prevents new execution immediately but preserves historical metadata and prior audit evidence.
- Supersession links the replacement revision and does not rewrite historical evaluations.
- No silent deletion of published or reviewed revisions.

A rule set cannot be published if its effective interval is invalid, overlaps an incompatible active revision, or lacks a jurisdiction/crop scope required by the rule.

## 4. Review and risk policy

- Every executable rule requires qualified domain review and at least the A2 source evidence review level required by the referenced claim.
- High-risk pest/pathogen or potentially destructive diagnostic assertions require R4-level approved source evidence and an authorized agronomy reviewer.
- The reviewer must inspect both supporting and contradicting conditions, missing-evidence behavior, scope exclusions, known limitations and false-positive/false-negative fixtures.
- The author cannot be the sole approver of their own rule revision.
- Review level is explicit metadata; it must not be inferred from reviewer job title or a free-text note.
- Publication requires all mandatory reviews to approve the same content hash.
- Emergency withdrawal requires an authorized actor, reason code and audit event; it must not rewrite past outputs.

The product owner and qualified agronomy reviewer must approve the initial risk taxonomy before real rules are authored.

## 5. Rule content validation

Rule documents are structured data validated against a versioned schema. Enforce:
- only the A3 allowlisted operators and declared operand types;
- canonical metric codes and canonical units from the metric catalog;
- finite numeric thresholds, valid ranges and nonnegative freshness windows;
- stable unique rule/condition IDs within a revision;
- exact crop, variety, historical-stage, jurisdiction/region and cultivation-system references;
- explicit validity intervals and valid ISO calendar dates;
- source claim and revision references that resolve to currently eligible A2 evidence at publication time;
- explicit missing-evidence and conflict behavior;
- bounded rule count, condition count, string length and payload size.

Reject executable expressions, SQL fragments, arbitrary JavaScript, user-defined operators, network references and unbounded nested structures. Unknown schema versions or operators fail closed.

## 6. Publication transaction and audit

Publication must execute atomically:
1. Lock or serialize the target rule-set revision.
2. Recompute canonical content hash.
3. Verify all required review decisions reference that hash.
4. Verify source claim/revision eligibility and review levels through the approved A2 projection.
5. Validate crop/domain/jurisdiction/effective interval and overlap constraints.
6. Validate fixture suite version and expected output results.
7. Record publication event and audit event in the same transaction.
8. Make the immutable published revision visible to the read-only A3 selector only after commit.

Use restrictive database roles, tenant/global scope constraints, RLS where tenant ownership applies, and least-privilege grants. Runtime A3 identity receives SELECT only on the approved published rule-set projection; it must not write governance records or read draft submissions.

## 7. Runtime selection contract

Given crop/domain, jurisdiction, and explicit `asOfDate`, the selector returns:
- exactly one eligible published rule-set revision, or
- an explicit `no_rules_available` / `rule_set_ambiguous` abstention.

Selection must verify publication status, effective interval, scope, content hash and source eligibility. Never select “latest” by creation timestamp alone. Do not merge multiple rule-set versions implicitly. If two published versions overlap incompatibly, fail closed and raise a governance integrity finding.

Historical replay must pin the exact rule-set revision/hash originally used; it must not silently resolve to the current published version.

## 8. Authorization

Separate permissions for:
- author/create draft;
- submit revision;
- review/approve;
- publish;
- withdraw/supersede;
- read governance metadata;
- runtime SELECT of published rules.

Use explicit server-side policy and audit all privileged transitions. A reviewer cannot approve their own submission. Runtime API callers cannot choose a rule-set ID/version to bypass selector policy. No tenant role receives governance write access by default.

## 9. Acceptance criteria

- Mutation of a published revision is rejected at both API and database boundaries.
- Any edit changes the revision hash and invalidates prior approvals.
- Publication fails if a review, source claim, source revision, fixture or hash is missing/mismatched.
- R4 is enforced for high-risk rules and cannot be downgraded by the author.
- Runtime identity can read published projection but cannot read drafts or write governance data.
- Ambiguous overlapping published versions fail closed.
- Withdrawal blocks new execution while preserving historical revision and audit.
- Cross-tenant access and unauthorized governance transitions are denied.
- Deterministic replay pins the exact historical rule-set version.
- Synthetic fixtures cannot be mistaken for published production rules.
- Migration, RLS, API authorization, PostgreSQL integration and disposable staging tests pass at exact commit.

## 10. Explicit non-goals

This contract does not authorize real agronomic rule authoring, diagnosis activation, treatment recommendations, persisted analysis runs, production migration/deployment or merge to `main`. Those require separate approval gates.
