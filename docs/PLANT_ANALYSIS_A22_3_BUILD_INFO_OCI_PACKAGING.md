# A22.3 — Deterministic Build Info and OCI Packaging

**Status:** implementation committed; OCI build verification pending exact-head CI.  
**Scope:** build metadata generation and local/CI OCI image assembly only. No registry publication or deployment.

## Implemented artifacts

- `release/plant-analysis-runtime-contract.json`: canonical, committed contract bytes describing engine/A1/A2/run versions, exact Node/npm toolchain, package and lockfile paths, install/build commands, entrypoint and OCI labels.
- `scripts/release/generate-build-info.mjs`: deterministic generator. It requires full Git commit/tree SHAs, validates exact Node.js/npm versions, verifies lockfile v3 and package identity, and hashes the exact committed API lockfile and runtime-contract bytes with SHA-256.
- `apps/api/Dockerfile`: multi-stage API image. Dependencies install with `npm ci`, lifecycle scripts disabled; runtime includes production dependencies only, runs as the non-root `node` user, and sets `TZ=Asia/Jakarta`.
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

Node.js and npm toolchain versions are pinned. The Docker base image currently uses the exact Node image version tag `node:22.24.0-bookworm-slim`, not an immutable OCI base digest. Therefore this slice establishes a controlled, repeatable build contract, but does **not** claim byte-for-byte reproducible OCI output. A22.4 must resolve and pin the base-image digest and record the final OCI manifest digest before signed admission.

## Safety and non-goals

- No image push, GHCR publication, signing key, OIDC exchange, registry insertion or production deployment.
- No production analysis admission.
- Existing analysis runs are not modified.
- Runtime admission remains a later A22.5 task; this Dockerfile does not yet block analysis on missing attestation.
