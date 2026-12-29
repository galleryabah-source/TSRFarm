# A22.5 — Runtime Engine Admission and Immutable Run Binding

**Status:** runtime gate and immutable run binding implemented on the draft feature branch; exact-head CI and external signer/admission provisioning remain pending. Production analysis admission is not enabled.  
**Parent:** A22.4 PR #283.  
**Purpose:** allow a production process to create a new analysis run only when the exact running OCI artifact is admitted by the A21 registry and its Ed25519 signature verifies against an externally managed trust store.

## 1. Scope and non-regression rule

This is an analysis-engine capability gate, not an application-wide startup gate.

- Farm, plot, crop, observation, care, harvest, inventory, offline sync and other non-analysis workflows remain available if engine admission fails.
- Only creation of a new plant-analysis run is blocked.
- Existing immutable runs remain readable and retain their historical provenance state.
- No existing run is backfilled with guessed build identity.
- No analysis result is upgraded to confirmed diagnosis by virtue of build admission.

## 2. Deployment inputs

The deployment controller supplies the following immutable process-level values:

- `TSRFARM_DEPLOYED_IMAGE_DIGEST`: `sha256:<64 lowercase hex>` of the exact OCI manifest/index deployed.
- `TSRFARM_ENGINE_ATTESTATION_ID`: UUID of the A21 admitted attestation.
- `TSRFARM_ENGINE_TRUSTED_PUBLIC_KEYS_FILE`: read-only mounted trust-store file.
- `TSRFARM_ENGINE_TRUSTED_PUBLIC_KEYS_SHA256`: expected SHA-256 digest of exact trust-store file bytes.

The image contains `/app/build-info.json`. It contains source commit/tree, engine version, package version, API lock digest, runtime contract digest, Node/npm versions and entrypoint.

These values must not be accepted from HTTP requests, tenant preferences, database user input or mutable per-request configuration. The deployment platform is the source of truth for image digest and selected attestation ID.

The trust store is configuration, not private key material. It contains only public keys and key metadata. The private signing key remains outside GitHub runners, OCI images and application runtime.

## 3. Trust-store format

The mounted JSON document uses schema `tsrfarm-engine-trust-store-v1`:

```json
{
  "schemaVersion": "tsrfarm-engine-trust-store-v1",
  "keys": [
    {
      "keyId": "tsrfarm-release-2026-q4",
      "algorithm": "ed25519",
      "publicKeyPem": "-----BEGIN PUBLIC KEY-----\\n...\\n-----END PUBLIC KEY-----",
      "status": "active"
    }
  ]
}
```

Requirements:
- Unique non-empty key IDs.
- Only `ed25519` is accepted; no algorithm negotiation or downgrade.
- PEM must parse as an Ed25519 public key.
- Only `active` keys admit new builds.
- Retired keys may remain available for historical signature verification, but cannot admit new builds.
- Duplicate key IDs, malformed PEM, unknown fields where prohibited, or trust-store digest mismatch block engine admission.

## 4. Process-start validation

At process start:

1. Read and schema-validate `/app/build-info.json`.
2. Validate all SHA-256 fields, full source commit/tree SHAs, engine version, package identity and exact toolchain versions.
3. Read the trust store and compare its exact byte digest to the deployment-provided digest.
4. Validate deployed OCI digest syntax and attestation UUID.
5. Query the A21 published non-revoked view by the exact attestation ID using the normal restricted application runtime role.
6. Reconstruct canonical JCS bytes from `attestation_document`.
7. Recompute `attestationSha256` from the canonical document with that field omitted.
8. Verify the detached Ed25519 signature over the complete canonical document bytes using the active public key selected by `signerKeyId`.
9. Compare all A21 registry columns, signed document fields, build-info values and deployment values:
   - engine version;
   - source commit and source tree;
   - OCI manifest digest;
   - dependency lock digest;
   - runtime contract digest;
   - attestation digest and signer key ID;
   - workflow run URI and builder identity.
10. Store the verified identity in an immutable process-local object.

Any failure sets capability state to `blocked`; the API process itself may start and serve non-analysis routes. Never synthesize an attestation or downgrade a production process to an unverified analysis mode.

## 5. Revocation and request-time freshness

Startup verification alone is insufficient because an attestation can be revoked while a process remains running.

Before every new analysis-run insert, the API must re-read the exact attestation ID from the published non-revoked projection using the same transaction/client that will perform the run. It must revalidate the identity fields and compare them with the immutable process-local verified identity.

- If the row is absent, revoked, mismatched or malformed, return HTTP 503 with `ENGINE_BUILD_NOT_ATTESTED`.
- If PostgreSQL is unavailable or the query times out, return HTTP 503 with `ENGINE_ADMISSION_UNAVAILABLE`.
- If the trust-store or process build identity was invalid at startup, return HTTP 503 with `ENGINE_BUILD_NOT_ATTESTED`.
- No run insert, review, advisory, mutation, audit side effect or partial transaction may occur after a failed admission check.
- The check and run insert must occur in one transaction with a consistent snapshot; the query must precede all writes.

This per-run lookup gives immediate revocation visibility and avoids a stale in-memory admission lease. If later optimized with caching, the cache must have a strict short TTL, revocation invalidation and a fail-closed database-unavailable policy.

## 6. Immutable run binding

New run records must persist:
- A21 `engine_attestation_id`;
- `build_artifact_sha256`;
- `source_commit_sha`;
- `source_tree_sha`;
- `dependency_lock_sha256`;
- `runtime_contract_sha256`;
- `attestation_sha256`;
- `signer_key_id`.

The run's immutable result document must include the same identity fields. The input hash must include the attestation ID and artifact digest so idempotency cannot replay a run under a different build.

A dedicated forward-only migration must:
- add nullable fields for legacy rows and non-null enforcement for new rows through a constraint/trigger;
- use a composite foreign key or equivalent immutable reference to A21 registry identity;
- prevent updates to build identity after insert;
- validate exact digest formats;
- preserve tenant and cycle foreign-key boundaries;
- grant no write capability to the runtime role beyond the existing run insert contract.

Do not change or reinterpret existing rows.

## 7. Endpoint behavior

- Existing read-only analysis endpoints continue returning historical records.
- New run creation checks admission before any write.
- `/healthz` remains process liveness.
- `/readyz` continues reporting core API/PostgreSQL readiness separately from analysis capability.
- A non-sensitive capability field may report `verified` or `blocked`, plus stable reason code; never expose signatures, PEM, private paths or sensitive deployment configuration.
- Do not expose public key material through tenant APIs.

## 8. Test matrix

1. Valid build-info, OCI digest, active public key and matching A21 row admit the process.
2. Missing build-info, malformed SHA, wrong source commit/tree or wrong engine version blocks analysis only.
3. Missing/invalid deployed OCI digest or attestation ID blocks analysis only.
4. Missing/revoked registry row blocks new runs.
5. Registry column/document mismatch blocks new runs.
6. Invalid attestation digest or Ed25519 signature blocks new runs.
7. Unknown, retired or wrong signer key blocks new runs.
8. Trust-store digest mismatch, malformed PEM or duplicate key IDs blocks new runs.
9. Request body cannot override process identity.
10. Revocation between process startup and run creation blocks that run.
11. Registry query failure returns 503 and produces zero inserted rows.
12. Failed admission produces zero writes across run, review, advisory and audit tables.
13. Existing non-analysis endpoints remain available during admission failure.
14. Legacy analysis runs remain readable and are explicitly marked as missing artifact identity.
15. Idempotent retry under the same attestation returns the same run; a different attestation changes the input hash and cannot reuse the prior idempotency key.

## 9. Rollout sequence

1. [x] Implement signature and trust-store verification as a pure tested module.
2. [x] Add process-start capability assessment and non-sensitive status.
3. [x] Add transaction-local request-time revocation check before run creation.
4. [x] Add forward-only migration 0068 and immutable run-to-build identity binding.
5. [x] Add synthetic integration fixture and run-ledger fail-closed database checks; full negative/revocation matrix remains to be expanded.
6. [ ] Keep production analysis blocked until A22.4 external signer/admission service and trust store are provisioned and at least one legitimate artifact has been admitted.
7. [ ] Enable only after security review and qualified agronomy review of the active rule corpus.

No signing keys, secrets, production registry rows, deployment or diagnosis activation are created by this contract.


## 10. Implementation notes — A22.5a

- `engine-attestation-verifier.ts` performs strict build-info validation, trust-store byte digest validation, JCS digest reconstruction, Ed25519 verification and cross-checks A21 registry/document/deployment identity.
- `engine-admission-gate.ts` loads build-info and a read-only public-key trust store at process start, verifies the selected published attestation and rechecks the same ID against the non-revoked view for each new run.
- `/readyz` exposes only the non-sensitive capability state; other application workflows remain available if analysis admission is blocked.
- New run creation checks admission before any analysis writes and stores the attestation ID, artifact digest, source commit/tree, dependency lock, runtime contract, attestation digest and signer key.
- Migration 0068 adds nullable provenance fields for legacy rows and a BEFORE INSERT guard that requires a published non-revoked attestation, matches all identity columns and checks the result document's embedded engine identity.
- The reproducibility manifest verifies the expanded input hash and engine identity. New runs report `build_identity_bound_replay_pending_artifact_retention`; legacy runs retain `blocked_missing_engine_artifact_identity`. Artifact retention is not yet proven, so exact replay is not claimed.
- Tests use synthetic non-production fixtures only. No signing private key, production trust-store, production attestation, image push or deployment is created.
