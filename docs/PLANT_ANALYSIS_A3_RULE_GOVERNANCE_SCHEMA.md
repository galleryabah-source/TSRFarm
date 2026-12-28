# A3 Rule-Set Governance Schema — Migration 0053

**Status:** Draft implementation; exact-head CI and security review required.  
**Migration:** `0053_plant_analysis_rule_set_governance.sql`  
**Runtime state:** No rule sets or executable rules are seeded. The API has no authoring, approval, publication, or diagnosis endpoint in this slice.

## Canonical data model

| Relation | Responsibility |
|---|---|
| `plant_analysis_rule_sets` | Stable global catalog identity and exact crop/domain/jurisdiction/cultivation scope. |
| `plant_analysis_rule_set_revisions` | Versioned JSON rule document, schema/engine versions, content hash, effective interval and lifecycle. |
| `plant_analysis_rule_revision_sources` | Rule-code-to-exact-A2-claim/revision references and relationship/rationale. |
| `plant_analysis_rule_reviews` | Append-only decisions bound to the exact submitted content hash. |
| `plant_analysis_rule_fixtures` | Versioned input/expected-output fixtures and validation hash/status. |
| `plant_analysis_rule_lifecycle_events` | Append-only lifecycle history. |
| `published_plant_analysis_rule_sets` | Security-barrier read model exposing published revisions and their eligible A2 source manifest. |

The catalog is global platform governance, not tenant-owned data. These relations intentionally have no `tenant_id`; tenant RLS is not the appropriate isolation boundary for centrally curated diagnostic rules. Runtime receives read access only to the published projection.

## Database-enforced gates

- A revision begins as `draft`; submitted content, hash, risk classification, scope and effective dates become immutable.
- Every rule must have a unique `ruleCode`, at least one mandatory condition, and an exact A2 source reference before submission.
- Review decisions are append-only, cannot be authored by the revision author, and bind to the exact content hash.
- Approval requires independent agronomist and product-owner approvals. Agronomist review is R3 minimum and R4 for high-risk rule sets.
- Publication checks the exact A2 approved projection, crop/domain/jurisdiction applicability, source validity covering the A3 effective interval, and at least one passed expert-reviewed fixture bound to the same hash.
- Publication locks the parent rule set and rejects overlapping published revision intervals.
- Published revisions cannot be edited or deleted. Withdrawal/supersession is an explicit audited lifecycle transition.
- Lifecycle transitions and generic maintenance audit events are written in the same database transaction.
- The runtime role cannot read governance backing tables or mutate governance records; it can only SELECT the published read model.

## Important implementation boundary

The canonical API serializer must compute SHA-256 over the canonical JSON rule document before submission and recompute/verify it before approval and publication. This migration enforces the hash format, immutable submitted payload, and exact hash binding across reviews and fixtures; it does not independently recompute JSON SHA-256 inside PostgreSQL. The future authoring/publishing service must implement this verification before any publication endpoint is enabled.

Reviewer qualification and role authorization (agronomist, product owner, publisher) must be resolved from trusted server-side authorization, never accepted from client-supplied role labels. No authoring or publishing grants are assigned to `app_runtime` in this migration.

## Non-goals

No real agronomic rules, tenant custom rules, diagnosis activation, treatment recommendation, API write route, production migration, production deployment, or merge to `main` is authorized by this schema slice. Qualified agronomy review remains a mandatory gate before any production rule content is authored or published.
