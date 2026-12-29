# A22.4c — Independent Build Admission Controller and Durable Replay Ledger

**Status:** admission orchestration, a PostgreSQL transaction adapter, migration 0069 and synthetic security tests implemented on an isolated feature branch. No external signer endpoint, workload identity, database credential, OIDC Environment or production registry write is provisioned.

## 1. Trust chain and process separation

The admission flow is deliberately split into independently replaceable adapters:

1. Verify GitHub Actions OIDC JWT signature, issuer, audience, expiry and exact release identity with the fixed GitHub JWKS endpoint.
2. Resolve the OCI artifact by immutable digest and independently verify the manifest, image labels, embedded build-info, entrypoint, base-image lock and platform.
3. Request a detached Ed25519 signature from an isolated signer adapter. The admission service never receives private key material.
4. Verify the returned JCS digest and Ed25519 signature against the hash-pinned active public trust store using the runtime verifier.
5. Persist the attestation and replay event atomically using the restricted `tsrfarm_release_admission` database group role.

A failure at any step prevents the database write. The application runtime, build runner and ordinary CI roles do not receive the release admission role or signer key.

## 2. Implemented components

### Admission orchestration

`apps/api/src/plant-analysis/engine-build-admission-service.ts`

- Requires a valid OIDC identity before calling the artifact verifier.
- Requires a digest-qualified immutable OCI reference; tags are not accepted as artifact identity.
- Requires independently verified image labels, base-image provenance and entrypoint.
- Validates the embedded build-info and binds source commit to the verified OIDC `sha`.
- Delegates signing to an isolated signer interface.
- Independently verifies the returned Ed25519 signature and attestation digest against the pinned trust store before storage.
- Returns stable fail-closed reason codes for identity, artifact, signature, replay and storage failures.

### PostgreSQL transaction adapter

`apps/api/src/plant-analysis/postgres-engine-admission-repository.ts`

- Opens one transaction and explicitly executes `SET LOCAL ROLE tsrfarm_release_admission`.
- Inserts the A21 attestation and A22.4c admission event in the same transaction.
- Commits only after both inserts succeed; any failure rolls back both.
- Does not use `service_role` or `app_runtime`.
- Requires a separately authenticated deployment principal with membership in the NOLOGIN group role. That membership is not granted by this migration.

### Durable replay ledger

Migration `0069_plant_analysis_engine_build_admission_replay_ledger.sql` (dependent only on A21 migration 0067; runtime run-binding migration 0068 remains isolated in PR #284) adds an append-only admission event table with:
- unique OIDC `jti` (the verifier rejects values longer than the ledger limit);
- unique repository ID + workflow run ID + run attempt;
- unique attestation binding;
- source commit, artifact digest, admission policy digest and service identity;
- immutable UPDATE/DELETE guard.

The admission role has SELECT/INSERT only on the attestation and admission-event tables. It has no revocation privilege. Revocation remains a separate operational authority.

## 3. Atomicity and replay guarantees

The database adapter inserts the attestation first, then its admission event, then commits. The unique constraints are evaluated inside the same transaction. A duplicate `jti`, duplicate workflow run attempt, duplicate attestation identity or unavailable database causes rollback; no partial admitted row is left behind.

The service does not attempt to make replayed requests succeed by changing the token ID. A workflow retry must use a new GitHub run attempt and pass the exact protected identity policy again.

## 4. Acceptance coverage

Synthetic tests cover:
- invalid OIDC rejected before artifact access or storage;
- artifact verifier failure and source mismatch;
- malformed/untrusted Ed25519 signature;
- durable replay/uniqueness conflict;
- database outage and invalid policy digest;
- atomic PostgreSQL transaction ordering, restricted role selection and rollback when the second insert fails.

SQL smoke coverage checks:
- duplicate OIDC `jti` rejection;
- duplicate workflow run-attempt rejection;
- runtime cannot read or write the private admission ledger;
- admission role cannot revoke or mutate admitted records.

The tests use synthetic keys and identities only. No live GitHub token, production key, registry write or deployment is involved.

## 5. Remaining gates

1. Implement and deploy a concrete OCI registry artifact verifier; the current service consumes a strict verifier interface and does not yet contact a registry.
2. Deploy the isolated signer adapter and configure external key custody. Do not put the private key in the API process or GitHub runner.
3. Configure GitHub protected release Environment, exact workflow/ref allowlist and required reviewers.
4. Provision a workload identity/database principal and grant membership in `tsrfarm_release_admission` only after authentication method and network boundaries are approved.
5. Add live integration tests against the actual OCI registry and signer service.
6. Verify revocation/rollback and key-rotation procedures with an admitted non-production artifact.

No signing key, secret, database login, external service, image publication, production attestation, merge or deployment is authorized by this implementation.


## Migration sequencing

This PR adds migration 0069 directly after A21 migration 0067. It does not include A22.5 runtime run-binding migration 0068, which remains isolated in PR #284. This avoids coupling the independent release-admission ledger to runtime activation and keeps existing run-ledger fixtures unchanged in this branch.

## A22.4d — Trust-state regression coverage

Additional verifier tests now exercise the trust-store lifecycle boundary:
- active key verifies a valid admitted attestation;
- retired key is blocked for current runtime admission;
- retired key is accepted only when historical verification is explicitly requested;
- a revoked/unpublished attestation represented as absent from the published projection fails closed;
- trust-store bytes that differ from the pinned digest are rejected.

These are deterministic synthetic-key tests. They do not rotate a production key, change the trust-store deployment, or write a revocation record. Operational key custody, scheduled rotation, emergency revocation and rollback remain external deployment gates.
