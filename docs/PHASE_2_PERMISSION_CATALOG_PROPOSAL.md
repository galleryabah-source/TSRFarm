# Phase 2 — Permission Catalog Proposal

**Status:** Candidate authorization vocabulary only. No role grants or API routes are approved by this document.  
**Parent work:** PR #31, `feature/phase-2-care-lifecycle-contract`.  
**Decision dependency:** Product-owner approval of the role × action matrix in `PHASE_2_PRODUCT_OWNER_DECISIONS.md`.

## 1. Existing authorization boundary

The current API permission type covers `farm`, `plot`, `cycle`, `observation`, `sync`, and `device` actions. It does not define Care, Treatment, or Harvest permissions.

Do not reuse `cycle:write` or `observation:write` as implicit authorization for new domain mutations. Until a new permission is explicitly approved and implemented, the corresponding operation must be unavailable and denied by default.

## 2. Candidate permission vocabulary

The following identifiers are proposals to make the owner decision precise. They are not present in the runtime permission union and must not be added to role grants without approval.

| Domain | Candidate permission | Intended action boundary |
|---|---|---|
| Care templates | `care_template:read` | Read template identity and permitted version metadata |
| Care templates | `care_template:draft` | Create or edit an unpublished draft |
| Care templates | `care_template:publish` | Publish a new immutable version |
| Care templates | `care_template:archive` | Archive a template without rewriting published history |
| Care tasks | `care_task:read` | Read task and lifecycle history |
| Care tasks | `care_task:create` | Create or schedule a task |
| Care tasks | `care_task:assign` | Assign or reassign an actor |
| Care tasks | `care_task:start` | Start an eligible task |
| Care tasks | `care_task:complete` | Complete an eligible task |
| Care tasks | `care_task:skip` | Skip an eligible task with required reason |
| Care tasks | `care_task:cancel` | Cancel an eligible task with required reason |
| Care tasks | `care_task:correct` | Submit an approved correction to task history |
| Treatment | `treatment:read` | Read actual performed-treatment records |
| Treatment | `treatment:record` | Record an actual treatment event |
| Treatment | `treatment:correct` | Submit an approved treatment correction/reversal |
| Harvest | `harvest:read` | Read harvest batches and history |
| Harvest | `harvest:record` | Record a harvest batch |
| Harvest | `harvest:correct` | Submit an approved harvest correction/reversal |
| Reporting | `phase2:export` | Export authorized Phase 2 records |

## 3. Why the actions are separated

- **Read vs write:** a read-only role must not gain mutation rights by implication.
- **Draft vs publish:** content preparation and publication have different governance consequences.
- **Task transition vs correction:** recording an operational transition is not the same as amending historical evidence.
- **Planned task vs actual treatment:** a scheduled activity is not proof that treatment occurred.
- **Harvest record vs correction:** a correction must preserve the original operational fact and its provenance.
- **Export:** bulk extraction is a distinct data-exposure boundary and should not be inferred from ordinary read access.

## 4. Route-to-permission mapping requirements

For each future route, document and test:

1. HTTP method and route pattern.
2. Candidate permission identifier.
3. Tenant membership and role check.
4. Tenant ownership and parent-object relationship checks.
5. Lifecycle preconditions and concurrency control.
6. Required audit/event/sync side effects.
7. Denial and rollback behavior.
8. Offline replay authorization, if supported.

A route must authorize the exact action, not merely the broad resource family. Unknown permissions and unknown roles must deny by default.

## 5. No implicit privilege inheritance

This proposal does not assume:
- owner or admin automatically receives every future privilege;
- agronomist may publish templates or record treatments;
- field_worker may complete tasks or record actual treatments;
- viewer may access every read or export endpoint;
- sync push grants permission to create any new domain record;
- a tenant-wide role implies farm-level assignment.

Each role/action cell remains a product-owner decision. The implementation must consume only the approved matrix.

## 6. Test contract after approval

After the role matrix is approved, create table-driven authorization tests covering all six roles against every approved action. Include:

- permitted action succeeds for an authorized same-tenant object;
- denied action returns a stable authorization error;
- denied mutation leaves domain rows, audit rows, lifecycle events, outbox and sync receipts unchanged;
- cross-tenant object identifiers do not reveal or mutate foreign records;
- same-tenant wrong-parent identifiers fail integrity validation;
- runtime SQL grants cannot bypass the application-level permission policy;
- unknown role/action fails closed;
- offline replay re-evaluates current server-side authorization.

Do not mark a matrix test as complete based only on unit tests of `roleCan`; route integration and database side-effect assertions are required.

## 7. Implementation gate

This proposal may be used to review naming and action granularity. It does not authorize:
- changing `TenantPermission` or `ROLE_PERMISSIONS`;
- adding route handlers;
- adding database grants or RLS policies;
- activating offline operation types;
- changing farm assignment behavior.

Those changes require the product-owner decision record and the Phase 2 schema/security gates.
