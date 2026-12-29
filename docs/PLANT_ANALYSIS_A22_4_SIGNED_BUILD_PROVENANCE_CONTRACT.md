# A22.4 — Signed OCI Build Provenance and Admission Contract

**Status:** OIDC verifier (PR #285), detached Ed25519 signing core (PR #286), independent admission orchestration and replay ledger (PR #287) are implemented and exact-head CI verified. External signer, OCI verifier, base-image lock, trust-store provisioning, workload identity and production registry write remain unconfigured.  
**Parent:** A22.3 PR #282.  
**Purpose:** bind an OCI manifest digest to an authenticated GitHub Actions build identity and a detached Ed25519 signature, then admit only verified provenance into the existing A21 append-only registry.

## 1. Trust boundaries

The build runner is not the trust root. A runner may build and export an image, but it must not be able to self-assert that its own provenance is trusted.

Trust chain:

1. GitHub Actions issues a short-lived OIDC identity token to the protected release workflow.
2. A separately administered signing/admission service validates the OIDC token cryptographically and enforces an exact allowlist of repository, repository ID, workflow path, workflow revision, protected ref, event and environment.
3. The service obtains the OCI manifest digest from the build output and independently verifies the artifact metadata and build-info.
4. An Ed25519 signing key held outside the GitHub runner (KMS/HSM or isolated signing service) signs the canonical attestation document.
5. The admission controller verifies the Ed25519 signature against a pinned public-key trust store, verifies all provenance bindings, and only then uses the restricted A21 release-operator identity to append the record.
6. The application runtime reads only the A21 published non-revoked projection.

OIDC authentication and Ed25519 attestation signing are separate controls. A valid OIDC token alone is not an artifact signature; an Ed25519 signature alone does not prove the trusted workflow built the artifact.

## 2. Exact workflow identity policy

The admission service must validate the signed JWT, not merely decode its claims. Required constraints:

- issuer is the official GitHub Actions OIDC issuer;
- audience equals the single configured TSRFarm release audience;
- repository and immutable repository ID match the approved repository;
- `workflow_ref` identifies the exact protected release workflow path and approved ref;
- `workflow_sha` matches the reviewed workflow revision;
- `ref` is the protected release ref; arbitrary feature branches, forks, pull requests and workflow_dispatch from unprotected refs are denied;
- `sha` equals the source commit in build-info;
- `run_id` and `run_attempt` are bound to the attestation and workflow run URL;
- the protected GitHub Environment has required reviewers and branch restrictions;
- the workflow uses least-privilege permissions: `contents: read`, `id-token: write`, and only the minimum permission required for publishing the immutable artifact.

The signing service must reject replayed/expired tokens and enforce a short validity window, expected audience, repository owner, workflow path, run ID, ref and commit. Do not accept user-supplied claims or arbitrary callback URLs.

## 3. Artifact and base-image identity

The OCI image manifest digest is the artifact identity. Record the manifest digest as 64 lowercase hexadecimal characters in A21 `build_artifact_sha256`; the original OCI `sha256:` notation may be retained in the attestation document for clarity.

A22.4 must close the A22.3 base-image limitation before any signature is admitted:

- resolve the exact Node base-image OCI manifest digest for the required platform;
- commit it in a reviewed base-image lock file;
- use `FROM image:tag@sha256:digest` in every build stage;
- pin platform (for example `linux/amd64`) or explicitly attest each platform manifest;
- reject floating tags and unpinned transitive build images;
- record base image reference and digest in the signed document.

For multi-platform images, sign and admit the top-level OCI index digest and retain every platform manifest digest and platform tuple. Do not substitute a config digest or local Docker image ID for the OCI manifest digest.

## 4. Canonical signed document

The attestation document is a JSON object using RFC 8785 JSON Canonicalization Scheme (JCS), UTF-8, SHA-256 and lowercase hexadecimal. Duplicate object keys, non-finite numbers, invalid UTF-8 and unknown schema versions are rejected.

Required fields:

| Field | Source |
|---|---|
| `schemaVersion` | `tsrfarm-oci-build-attestation-v1` |
| `engineVersion` | Runtime contract |
| `sourceCommitSha` | Full Git commit SHA |
| `sourceTreeSha` | Full Git tree SHA |
| `buildArtifactSha256` | Final OCI manifest digest, without prefix |
| `buildArtifactUri` | Immutable OCI repository and digest reference |
| `dependencyLockSha256` | Embedded build-info and committed API lockfile |
| `runtimeContractSha256` | Embedded build-info and committed runtime contract |
| `baseImages` | Exact image references, manifest digests and platform tuples |
| `apiPackageName`, `apiPackageVersion` | Build-info |
| `nodeVersion`, `npmVersion` | Build-info |
| `entrypoint` | Runtime contract |
| `workflowRunUri` | GitHub Actions run URL |
| `workflowRunId`, `workflowRunAttempt` | Verified OIDC claims |
| `workflowRef`, `workflowSha`, `repositoryId` | Verified OIDC claims |
| `builderIdentity` | Verified workflow identity |
| `buildStartedAt`, `buildFinishedAt` | Trusted build job timestamps |
| `signerKeyId` | Active Ed25519 public-key identifier |
| `attestationSha256` | SHA-256 of canonical payload with this field omitted |

Digest construction is non-circular:
1. Construct the unsigned payload without `attestationSha256` or signature.
2. Canonicalize with JCS and hash with SHA-256.
3. Add the resulting `attestationSha256` to the document.
4. Canonicalize the complete document including `attestationSha256`.
5. Sign those complete canonical bytes using Ed25519.
6. Store the detached base64 signature separately in A21 `attestation_signature`.

The signature must verify over the complete canonical document bytes. The attestation digest must independently verify over the unsigned canonical payload bytes. The admission controller must reject if either check fails.

## 5. Key custody and rotation

- Private key material never enters source control, image layers, build logs, GitHub artifacts or application runtime.
- Preferred signer: external KMS/HSM or isolated signing service accessible only after OIDC validation.
- Public keys are pinned in a separately controlled admission trust store with key ID, algorithm, validity window, activation and retirement metadata.
- Key rotation is overlap-based: publish and verify the new public key before switching signers; retain old public keys for historical signature verification.
- Compromised keys are disabled for new admission immediately; affected attestations are revoked through the A21 append-only revocation table.
- No generated or ephemeral key may be admitted to production.
- No private key is to be created or stored by this repository change.

## 6. Admission checks

Before the A21 insert, the trusted admission controller independently checks:

1. OIDC signature, issuer, audience, expiry and exact workflow allowlist.
2. Workflow run completed successfully and belongs to the protected release workflow.
3. Source commit and tree match build-info and the checked-out source.
4. API lockfile and runtime-contract digests match build-info.
5. Every base image is digest-pinned and its digest matches the committed lock.
6. OCI manifest digest resolves to the exact immutable artifact.
7. Image labels match build-info and attestation fields.
8. Entrypoint, engine version, Node/npm toolchain and platform match the runtime contract.
9. Ed25519 signature and attestation digest are valid under an active trusted key.
10. No existing conflicting attestation identity exists.

Any mismatch, missing artifact, missing workflow identity, unavailable trust store, invalid signature or incomplete check denies admission. No partial database row is inserted.

## 7. A21 registry mapping

Map verified fields to the existing A21 columns without changing the registry schema:

- `engine_version` ← `engineVersion`
- `source_commit_sha` / `source_tree_sha`
- `build_artifact_sha256` ← final OCI manifest digest
- `dependency_lock_sha256`
- `runtime_contract_sha256`
- `attestation_sha256` and full `attestation_document`
- `signature_algorithm = ed25519`
- `attestation_signature` ← detached base64 Ed25519 signature
- `signer_key_id`
- `builder_identity`
- `workflow_run_uri`
- build start/finish timestamps
- `admission_verified_by` ← immutable admission service identity
- `admission_verification_method = github_actions_oidc_ed25519`
- `admission_verified_at`

The admission service uses the restricted release-operator database identity. The application runtime and ordinary CI roles must never receive this credential.

## 8. Failure and rollback behavior

- Signing or admission failure leaves no admitted row and no deployment.
- A built but unsigned image is an untrusted candidate and must not be deployed.
- A signed image with failed admission remains untrusted.
- A compromised or superseded admitted build is revoked with a separate immutable A21 revocation record.
- Rollback may deploy only a previously admitted, non-revoked digest.
- Never delete or rewrite historical attestations to hide an incident.

## 9. Required acceptance tests

- OIDC tokens from fork, pull request, wrong repository, wrong repository ID, wrong ref, wrong workflow, wrong workflow SHA, wrong audience and expired/replayed token are rejected.
- Source SHA/tree mismatch is rejected.
- Lockfile, runtime contract, base-image, OCI manifest, image-label and build-info mismatches are rejected.
- Malformed JCS payload, duplicate keys, digest mismatch, invalid signature, unknown/revoked signer key and algorithm downgrade are rejected.
- Valid attestation is admitted once; replay/duplicate admission is idempotent or rejected without a second conflicting row.
- Admission service outage fails closed.
- Runtime identity has no ability to sign, admit or revoke.
- Revocation removes the build from the published runtime projection.

## 10. Delivery gates

- A22.3: local OCI packaging and build-info verification — completed in CI; image not published.
- A22.4a: **implemented and exact-head CI verified** — pin Node base-image OCI index and linux/amd64 manifest digests, embed their lock hash and metadata in build-info, repeat them as OCI labels, and verify the index/child-manifest pair against the registry before building. Production admission remains blocked until the full exact-head OCI build and downstream integration gates pass.
- A22.4b.1: **implemented** — strict GitHub Actions OIDC JWT identity verifier, PR #285; library only, not an external signer.
- A22.4b.2: **partially implemented** — detached Ed25519 signing core, PR #286; isolated external signer and production trust-store lifecycle remain pending separate key custody and owner approval.
- A22.4c: **implemented in code** — independent admission orchestrator, atomic least-privilege A21 insert and immutable replay ledger, PR #287; external OCI and signer adapters remain deployment gates.
- A22.4d: **synthetic regression coverage implemented** — negative identity, artifact/build-info mismatch, replay, trust-store tampering, active/retired key behavior and revoked/unpublished projection. Live key rotation and revocation drills remain pending.
- A22.5: runtime admission gate and immutable run binding.

This document authorizes no signing key creation, secret provisioning, production registry write, image publication or deployment.


## A22.4a implementation update — digest-pinned Node base image

The repository now contains `release/base-images.lock.json` for the official `docker.io/library/node:22.24.0-bookworm-slim` image and the fixed `linux/amd64` target:

- OCI index digest: `sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e`
- linux/amd64 platform manifest digest: `sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6`
- Both Docker build and runtime stages use the index digest, with the build explicitly targeting `linux/amd64`.
- The build-info generator hashes the lock file and embeds index digest, platform and platform manifest digest.
- OCI labels repeat these values; the runtime image retains the lock file beside `/app/build-info.json`.
- OCI CI fetches the immutable index from Docker Registry v2 via Buildx, checks the index digest and confirms the amd64 child manifest matches the committed lock before building.

The digest pair was resolved against the official Docker Registry v2 manifest response for the pinned tag. The workflow repeats that verification against the live registry on every relevant CI run. This update does not publish the image or deploy it.


### A22.4a exact-head CI result

The digest-pinned OCI build and runtime metadata chain passed on source head `0b1990428d7426961a0d2465e046e58e4156494d`:
- Registry index digest and linux/amd64 child manifest match the live Docker Registry response.
- Both Docker stages resolve the pinned OCI index digest.
- The actual Docker image build completed; generated `build-info.json` includes the base-image lock hash and both OCI digests.
- Runtime image contains `/app/build-info.json` and `/app/base-images.lock.json`.
- Embedded build identity and all OCI config labels match.
- OCI build identity workflow passed, along with API, database/RLS and disposable PostgreSQL rehearsal workflows.

This closes the previous build-info schema mismatch. It does not yet implement a production registry-fetching OCI verifier or external signer.
