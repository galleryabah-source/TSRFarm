# A22.3 — Deterministic Build Info and OCI Packaging

**Status:** implementation committed; exact-head OCI build verification passed in PR #282; base image is now pinned in the A22.4a follow-up.  
**Scope:** build metadata generation and local/CI OCI image assembly only. No registry publication or deployment.

## Implemented artifacts

- `release/plant-analysis-runtime-contract.json`: canonical, committed contract bytes describing engine/A1/A2/run versions, exact Node/npm toolchain, package and lockfile paths, install/build commands, entrypoint and OCI labels.
- `scripts/release/generate-build-info.mjs`: deterministic generator. It requires full Git commit/tree SHAs, validates exact Node.js/npm versions, verifies lockfile v3 and package identity, and hashes the exact committed API lockfile and runtime-contract bytes with SHA-256.
- `apps/api/Dockerfile`: multi-stage API image. Dependencies install with `npm ci`, lifecycle scripts disabled; runtime includes production dependencies only, runs as the non-root `node` user, and sets `TZ=Asia/Jakarta`.
- `release/base-image-lock.json`: immutable Node OCI index digest and linux/amd64 child manifest digest, checked against the official registry index before build.
- Both Docker stages use the same digest-pinned Node image; build-info embeds the base-image lock digest and platform identity.
- `.github/workflows/oci-build-check.yml`: builds but does not publish an OCI image; checks embedded build metadata, source identity, digest formats, OCI labels, runtime entrypoint and non-root identity.

## Identity model

The embedded build-info contains:
- schema and engine version;
- full source commit and source tree SHA;
- API package name/version;
- SHA-256 of exact API package-lock bytes;
- SHA-256 of exact runtime contract bytes;
- exact Node/npm versions and runtime entrypoint.

OCI labels bind the source revision, engine version, dependency lock digest and runtime contract digest. The CI check compares OCI labels against the embedded build-info, not merely against digest-shaped strings.

The OCI image manifest digest is deliberately not embedded inside the image (self-reference). It must be captured externally from the built/published artifact by the trusted A22.4 admission workflow and mapped to A21 `build_artifact_sha256`.

## Reproducibility boundary

Node.js and npm toolchain versions are pinned. The Node base image is pinned to OCI index `sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e` and the `linux/amd64` manifest `sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6`. CI checks the platform descriptor and builds explicitly for linux/amd64. The final TSRFarm OCI manifest digest is still captured externally during the future signed admission workflow; no claim of byte-for-byte reproducibility is made until all other inputs (including package registry artifacts and build environment) are also controlled.

## Safety and non-goals

- No image push, GHCR publication, signing key, OIDC exchange, registry insertion or production deployment.
- No production analysis admission.
- Existing analysis runs are not modified.
- Runtime admission remains a later A22.5 task; this Dockerfile does not yet block analysis on missing attestation.
