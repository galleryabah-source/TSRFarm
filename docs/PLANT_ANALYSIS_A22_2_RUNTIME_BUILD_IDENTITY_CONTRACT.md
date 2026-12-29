# A22.2 — Runtime Build Identity Contract

**Status:** contract draft; no runtime code or deployment configuration is changed by this document.  
**Parent:** A22.1 deterministic dependency lockfiles.  
**Purpose:** define the exact identity a running plant-analysis engine must present before it may create a new immutable analysis run.

## 1. Non-negotiable boundary

A human-readable `engineVersion` is not proof of the executable that ran. A22.2 defines a binding across:

- Git source commit and source tree;
- API dependency lockfile digest;
- canonical runtime-contract digest;
- build-time metadata embedded in the artifact;
- OCI image manifest digest supplied by the trusted deployment controller;
- admitted immutable A21 attestation ID.

The application must not infer, synthesize, or backfill missing provenance. Existing runs remain explicitly blocked for exact historical engine replay where artifact identity is absent.

This is an engine capability gate, not an application-wide availability gate. Farm, plot, observation, care, harvest, sync and other non-analysis workflows must continue to work if the analysis build cannot be attested. Only creation of a new plant-analysis run is blocked.

## 2. Build metadata document

The image contains a deterministic `/app/build-info.json` generated before image assembly. It contains no secrets and no wall-clock timestamp.

Required fields:

| Field | Meaning |
|---|---|
| `schemaVersion` | `tsrfarm-build-info-v1` |
| `engineVersion` | Exact engine implementation version |
| `sourceCommitSha` | Full 40-character Git commit SHA |
| `sourceTreeSha` | Full 40-character Git tree SHA |
| `apiPackageVersion` | API package version |
| `dependencyLockSha256` | SHA-256 of the committed API lockfile bytes |
| `runtimeContractSha256` | SHA-256 of canonical runtime contract bytes |
| `nodeVersion` | Exact Node.js version used for the build |
| `npmVersion` | Exact npm version used for dependency resolution |
| `entrypoint` | `apps/api/dist/server.js` |

Build metadata deliberately excludes the OCI image digest: embedding a digest of an image inside that same image would create a self-reference. The final OCI digest is supplied separately by the trusted deployment controller.

## 3. Canonical runtime contract

The contract document is versioned and committed in source control. It defines behavior-affecting inputs, not secret values:

- build-info schema and required fields;
- engine, run, A1, A2 and A3 contract versions;
- Node.js and npm toolchain versions;
- API entrypoint and build command;
- dependency lockfile path and digest algorithm;
- required runtime configuration variable names and validation rules;
- database admission query and expected registry fields;
- analysis-run fail-closed behavior;
- canonicalization algorithm and hash encoding.

Canonical bytes use RFC 8785 JSON Canonicalization Scheme (JCS), UTF-8, SHA-256, lowercase hexadecimal. The digest field itself and detached signature are excluded from the hashed payload. No generated timestamp, random identifier or deployment-specific secret may enter the canonical contract.

## 4. Deployment-provided identity

The trusted deployment controller injects:

- `TSRFARM_DEPLOYED_IMAGE_DIGEST`: exact OCI manifest digest in `sha256:<64 lowercase hex>` form;
- `TSRFARM_ENGINE_ATTESTATION_ID`: UUID of the admitted A21 registry row.

These are deployment metadata, not user-controlled request fields. They must be sourced from the same successful signed build-and-admission workflow that produced the deployed image. A request body, tenant setting, database user input or ordinary mutable application setting must never override them.

The application reads `/app/build-info.json`, validates its schema and hashes, then compares all available fields against the selected row in `published_plant_analysis_engine_build_attestations`:

- attestation ID;
- engine version;
- source commit and tree;
- OCI artifact digest;
- dependency lock digest;
- runtime-contract digest;
- attestation digest and signer key ID;
- admission verifier identity and method.

A missing row, revoked attestation, malformed digest, mismatched field, unavailable registry or invalid build-info document means the engine is not admitted.

## 5. Runtime capability state

The analysis capability has three explicit states:

1. `verified` — all local metadata and the admitted, non-revoked registry record match.
2. `unverified` — development/test process without production attestation; never represented as replayable production evidence.
3. `blocked` — production metadata absent, invalid, revoked, mismatched or registry verification unavailable.

Only `verified` may create a new production analysis run. For `blocked`, the run-creation endpoint returns HTTP 503 with stable code `ENGINE_BUILD_NOT_ATTESTED`; it must not insert a run row, snapshot, advisory or other side effect. Do not block the rest of the application.

The verified identity is captured once per process start and is immutable for that process. A deployment must restart the process to change build identity. Readiness exposes a non-sensitive capability status and attestation ID; it must never expose signatures, secrets or private paths.

## 6. Database and privilege boundary

- Runtime reads only the A21 published projection.
- Runtime cannot insert, update or revoke attestations.
- Runtime cannot choose a different attestation per request.
- The release admission identity remains separate from application runtime.
- Revocation removes the build from the projection; an already running process must not continue accepting new analysis runs indefinitely on stale admission. A22.4 must define bounded revalidation/lease behavior and fail-closed handling when the registry becomes unavailable.

## 7. Compatibility and historical records

- Existing run schema and immutable run documents are not rewritten by this contract.
- New run rows must bind the exact admitted attestation ID and digest in a later migration/API slice.
- Existing runs without a build attestation remain `blocked_missing_engine_artifact_identity`.
- No retroactive source commit, image digest or dependency digest is fabricated.
- Engine version changes without a new build attestation are rejected for production analysis capability.

## 8. Required tests before activation

- Valid admitted build metadata matches all digest and identity fields.
- Missing/invalid environment variables fail closed.
- Invalid build-info JSON, schema or digest fails closed.
- Missing, revoked or mismatched attestation fails closed.
- Database unavailable fails closed for analysis only.
- Tenant request cannot override process build identity.
- Non-analysis API workflows remain available while analysis capability is blocked.
- Analysis run creation under blocked capability returns 503 and creates zero rows.
- Process restart with a new admitted image changes the immutable capability identity.
- Revocation revalidation expires admission within the explicitly bounded interval.

## 9. Delivery sequence

- **A22.1:** deterministic lockfiles and `npm ci` — implemented; exact-head CI passed.
- **A22.2:** this runtime identity contract — documentation only.
- **A22.3:** deterministic build-info and OCI packaging.
- **A22.4:** signed provenance generation, OIDC verification and trusted admission.
- **A22.5:** runtime admission gate and immutable run binding.
- **A22.6:** replay verification and revocation revalidation.

No diagnosis activation, treatment recommendation, farm action, production deployment, signing-key creation or production attestation admission is authorized by A22.2.
