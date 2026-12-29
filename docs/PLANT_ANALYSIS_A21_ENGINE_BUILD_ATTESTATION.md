# A21 — Engine Build Attestation Registry

**Status:** draft engineering gate; registry schema and least-privilege controls implemented, trusted admission workflow not yet implemented.  
**Migration:** `0067_plant_analysis_engine_build_attestation_registry.sql`

## Objective

Bind every future plant-analysis run to an immutable engine build identity, not only a human-readable engine version. The attestation records the exact source commit/tree, built artifact digest, dependency-lock digest, runtime-contract digest, builder workflow identity, signer key ID, detached signature and admission-verifier identity.

## Attestation admission boundary

- The build workflow must create a canonical attestation document and sign it using an approved Ed25519 key.
- A trusted release admission workflow must verify the signature, signer trust policy, GitHub Actions OIDC identity, repository/workflow/ref, successful build/test provenance, and exact digest bindings before inserting a row.
- PostgreSQL stores the verifier's admitted record and enforces append-only behavior. PostgreSQL does **not** perform Ed25519 signature verification itself.
- Only the NOLOGIN `tsrfarm_release_operator` role can insert attestation and revocation records. It cannot update or delete them.
- Application runtime receives SELECT only through `published_plant_analysis_engine_build_attestations`; it cannot read or write the private base tables.
- Revocation is append-only. The runtime projection immediately excludes revoked builds; no attestation row is overwritten.

## Required digest subjects

1. `sourceCommitSha` and `sourceTreeSha` — exact Git source identity.
2. `buildArtifactSha256` — digest of the exact deployable engine artifact, not merely a source archive label.
3. `dependencyLockSha256` — digest of a committed, deterministic dependency lockfile.
4. `runtimeContractSha256` — digest of the runtime contract/config schema that affects engine behavior.
5. `attestationSha256` — digest of the canonical attestation document excluding its digest field and detached signature.

The attestation document's key fields are constrained against their normalized columns. Detached signature and signer key ID are retained for independent audit.

## Current blockers — do not issue production attestations yet

- Repository inspection found no `apps/api/package-lock.json`, root lockfile, `pnpm-lock.yaml`, or `yarn.lock` on the A20 branch.
- API CI currently runs `npm install --no-package-lock --ignore-scripts`; dependency resolution is therefore not pinned by a committed lockfile.
- There is no trusted Ed25519 signing/admission workflow or approved signer-key registry wired to deployment.
- No deployment artifact digest is currently passed to the running API process.

Until these blockers are closed, no build can truthfully be marked replayable and no production attestation should be inserted. The registry migration is groundwork only.

## Migration and access

Migration `0067` creates immutable attestation and revocation ledgers plus a security-barrier published projection. Application runtime reads only the projection. The release operator is NOLOGIN and intended to be assumed only by a controlled release admission identity. Smoke tests verify append-only semantics, runtime visibility, denied base-table access, denied runtime revocation and revocation filtering.

## Next gate (A22)

- Commit a deterministic dependency lockfile and change CI to `npm ci`.
- Define the canonical runtime contract and build artifact packaging.
- Generate build artifact digest in CI and create signed provenance.
- Verify signature and OIDC workflow identity in a separate trusted admission job.
- Only then admit the build record and wire the exact attestation ID/digest into immutable run creation and A20 manifest.
- Historical runs remain explicitly `blocked_missing_engine_artifact_identity`; do not retroactively invent build provenance.

No diagnosis activation, automatic treatment, production deployment or merge is authorized by A21.
