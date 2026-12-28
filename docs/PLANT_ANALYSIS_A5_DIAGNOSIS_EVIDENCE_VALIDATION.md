# A5 Diagnosis Evidence Validation Contract

**Contract:** `a5-evidence-validation-v1`  
**Status:** Implemented as a deterministic, read-only validation gate; agronomy/product acceptance remains pending.  
**Dependencies:** A1 immutable evidence snapshot, A2 matched approved claims, A3 differential result.

## 1. Objective

A5 verifies that every evidence, rule and source reference emitted by A3 is traceable to the exact immutable inputs used by the run. It prevents a candidate or rule evaluation from citing fabricated, stale-out-of-snapshot, unrelated or unmatched evidence identifiers.

A5 is a provenance/integrity validator. It does not independently establish biological truth, diagnose a plant, calibrate confidence, or approve treatment.

## 2. Trust boundary

Only server-assembled values are trusted:
- Canonical evidence IDs derived from the exact A1 snapshot and the server's deterministic evidence adapter.
- A2 matched claim IDs from the server-side applicability evaluation.
- A3 rule evaluations and candidates produced by the deterministic evaluator.

Client-provided evidence text, candidate lists, source IDs or rule IDs are never accepted as validation inputs.

## 3. Required invariants

For each historical-stage evaluation:

1. Canonical A1 evidence IDs are unique and non-empty.
2. Every rule evaluation has a unique rule ID, cause code, well-formed evidence arrays and source claim references.
3. Every rule evidence-for/evidence-against ID exists in the canonical A1 evidence set.
4. Every rule source claim ID exists in that stage's A2 matched claim set.
5. Candidate cause codes are unique within the stage.
6. Every candidate references one or more rule IDs belonging to the same cause code in that stage.
7. Every candidate source claim ID exists in the stage's A2 matched claim set.
8. Every candidate evidence-for/evidence-against ID exists in the canonical A1 set and is emitted by one of the candidate's referenced rule evaluations in the corresponding evidence direction.

A5 does not reinterpret the evaluator's tri-state logic, change candidate status, rank candidates or convert unknown evidence to negative evidence.

## 4. Failure behavior

Any violated invariant makes validation fail closed. The API returns `ANALYSIS_EVIDENCE_INTEGRITY_FAILED` and does not persist a partial analysis run. The response includes stable issue codes and bounded reference context for debugging. The validation result is also persisted in the immutable run document for successful runs.

Initial issue codes:
- `STAGE_RESULT_INVALID`
- `A2_MATCHED_CLAIMS_INVALID`
- `RULE_EVALUATION_INVALID`
- `RULE_SOURCE_NOT_IN_A2`
- `RULE_EVIDENCE_NOT_IN_SNAPSHOT`
- `CANDIDATE_DUPLICATE`
- `CANDIDATE_RULE_REFERENCE_INVALID`
- `CANDIDATE_SOURCE_NOT_IN_A2`
- `CANDIDATE_SOURCE_NOT_IN_RULE`
- `CANDIDATE_EVIDENCE_NOT_IN_RULE`
- `CANDIDATE_EVIDENCE_NOT_IN_SNAPSHOT`

## 5. Determinism and audit

Issue ordering is stable by stage index, issue code and reference. The result reports the validator contract version, canonical evidence count, checked evidence/rule/source reference counts, validity and issue list. It is included in the canonical A3 result document and therefore covered by the existing result SHA-256.

The validator is pure and read-only. It has no database, network, AI or wall-clock dependency.

## 6. Acceptance tests

Unit tests cover valid references, invented A1 evidence, candidate evidence not emitted by its rule, wrong rule/cause references, unmatched A2 source claims, duplicate candidates, duplicate canonical evidence IDs and malformed stage structures. API integration asserts that persisted runs contain a valid A5 validation result. API build/unit, PostgreSQL integration, browser E2E, database/RLS and disposable PostgreSQL staging must pass on the exact final commit.

## 7. Non-goals and release gates

A5 does not prove that an observation was measured correctly, that a source claim is scientifically correct, or that a rule is agronomically appropriate. Those require field/lab provenance, qualified review, governed knowledge publication and pilot evaluation.

No confirmed diagnosis, treatment authorization, treatment execution, AI inference, production migration or deployment is introduced by A5.
