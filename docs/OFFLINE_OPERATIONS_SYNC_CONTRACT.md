# Offline Operations Sync Contract — Web and Android

## Current state

The browser outbox currently supports `observation.create` and is tenant/device scoped in IndexedDB v3. The new care-task, treatment, harvest and ledger API endpoints are online-first and idempotent, but they are not yet accepted by the offline sync endpoint. Do not queue these new operations locally until the server contract below is implemented and tested.

## Proposed operation envelope

Each queued operation is immutable after enqueue:

- `operationId`: UUID unique within tenant + device.
- `type`: versioned allowlist value, initially `care_task.create.v1`, `care_task.assignment.v1`, `care_task.start.v1`, `care_task.complete.v1`, `treatment.create.v1`, `harvest.create.v1`, `ledger.create.v1`.
- `tenantId`, `deviceId`: derived from the authenticated session/device binding, never trusted from payload alone.
- `clientMutationId`: stable UUID retained across retries and mapped to the target row's unique mutation key.
- `payloadHash`: SHA-256 of canonical JSON, calculated client-side for diagnostics and recalculated server-side for enforcement.
- `createdAt`, `sequence`, optional `dependsOnOperationIds`.
- `status`: pending, inflight, accepted, rejected or conflict; retry metadata is local only.

The current compound outbox key `(tenantId, deviceId, operationId)` remains the isolation boundary. A future IndexedDB v4 migration must preserve tenant/device-scoped records and must never import unscoped legacy operations.

## Delivery and transaction semantics

1. Delivery is at-least-once. Exactly-once network delivery is not claimed.
2. Server idempotency is enforced by unique tenant-scoped mutation IDs plus canonical payload hash.
3. A retry with the same mutation ID and same hash returns the original resource acknowledgement.
4. A retry with the same mutation ID and a different hash is rejected as an idempotency-key reuse conflict.
5. Each operation commits independently with its resource write, audit event and sync receipt in one PostgreSQL transaction. A batch can therefore return partial acknowledgements.
6. The server revalidates OIDC identity, tenant membership, role, device binding, parent cycle and object ownership for every operation.
7. The server derives tenant and device context from the verified request, not from client-supplied identifiers.

## Dependency ordering

- A task must exist before task assignment/start/completion.
- A task may be referenced by a treatment record only within the same tenant and planting cycle.
- A harvest record must exist before a revenue ledger entry references it.
- Operations that depend on an unacknowledged operation carry `dependsOnOperationIds`; the client sends them only after dependency acknowledgement or sends an ordered batch with server-enforced dependency resolution.
- Failed dependencies remain visible to the user; the client must not silently discard them.

## Conflict policy

- Care task transitions are state-machine guarded. A stale completion cannot overwrite a cancelled or already completed task.
- Assignment changes use optimistic concurrency with a server version or `updated_at` precondition before offline editing is enabled.
- Treatment, harvest and ledger facts are append-only; corrections are new compensating records, not in-place edits.
- Cross-tenant, cross-device, foreign-cycle or unauthorized writes return a terminal rejected acknowledgement with no resource mutation.
- Transient network/server errors are deferred with bounded exponential backoff and jitter. Authorization and validation failures are not retried indefinitely.

## Mobile storage and security

- Never store bearer tokens in the outbox payload.
- Bind every local queue to the current tenant and verified device identity.
- Use encrypted native storage for sensitive operation payloads where platform support permits; clear session-scoped data on logout or device revocation according to retention policy.
- Photos and evidence uploads use a separate resumable upload protocol; a queued operation references a verified upload handle, not an arbitrary URL.
- UI must display pending, accepted, rejected and conflict states with an actionable resolution path.

## Acceptance gates before enabling offline operations

- IndexedDB v4 migration tests and Android durable-storage tests pass.
- Server integration tests cover every operation type × six roles × foreign tenant × foreign cycle × device mismatch.
- Concurrent duplicate delivery produces one resource row and one logical audit/receipt.
- Crash injection before/after transaction commit proves retry behavior.
- Partial batch acknowledgements preserve dependency ordering.
- Device revocation prevents further writes without deleting server history.
- Field pilot confirms queue recovery after process termination and intermittent connectivity.

## Framework decision

Capacitor and React Native must run this same contract. The framework is selected on measured offline durability, background execution, camera/GPS integration, secure storage, APK performance and maintenance cost—not on UI demo speed.
