# A22.4b — GitHub Actions OIDC Release Identity Verifier

**Status:** reusable verifier and synthetic tests implemented on an isolated feature branch. No release workflow, OIDC token issuance, signer, trust-store secret, database credential or admission endpoint is provisioned.

## Objective

Provide a small, independently reusable verifier for the short-lived GitHub Actions OIDC JWT that will be presented to the future Ed25519 signer/admission service. OIDC authentication is one part of provenance; it does not itself sign an OCI artifact or authorize an A21 registry insert.

## Implementation

Source: `apps/api/src/plant-analysis/github-oidc-release-identity.ts`

- Verifies JWT signature using `jose` and GitHub's fixed public JWKS endpoint.
- Pins issuer to `https://token.actions.githubusercontent.com`.
- Requires a single configured audience and RS256 only.
- Enforces exact repository name and immutable repository/repository-owner IDs.
- Enforces exact workflow reference and workflow revision SHA.
- Enforces exact protected branch ref, `push` event, branch ref type and protected GitHub Environment.
- Binds OIDC `sha` to the expected full source commit SHA.
- Requires short-lived token timing claims, non-empty `jti`, run ID and run attempt.
- Returns a normalized workflow run URI and builder identity only after all checks pass.
- Never trusts decoded-but-unverified claims.

## Replay and authority boundaries

This module intentionally does not:
- sign artifacts or create Ed25519 keys;
- provision GitHub Environment reviewers or repository secrets;
- insert/revoke A21 registry rows;
- grant a database role or deploy an image;
- provide replay prevention by itself.

The future isolated signer/admission service must persist and reject reused `jti` values and bind run ID + attempt + source SHA to a single artifact digest. It must also independently verify the artifact and build metadata before signing.

## Tests

Synthetic RSA/JWT fixtures cover:
- valid exact release identity;
- invalid JWT signature, expired token and wrong audience;
- pull-request event, unprotected ref and tag ref;
- wrong repository and immutable repository IDs;
- wrong workflow file/revision or source commit;
- wrong environment/subject;
- malformed policy and oversized token.

No live GitHub OIDC token or production secret is used in tests.

## Remaining release gates

1. Configure an exact protected release workflow and GitHub Environment policy after owner review.
2. Implement signer key custody outside GitHub runners; no key material in this repository.
3. Add durable replay prevention and artifact-digest binding in the independent service.
4. Verify the canonical Ed25519 payload and map the accepted identity to the A21 registry.
5. Run negative end-to-end tests before any artifact is admitted.

No paid service is required by this verifier. Any future paid KMS/HSM or external service requires cost disclosure and explicit owner approval. No signing key, secret, image publication, A21 registry write, merge or deployment is authorized here.


## A22.4b.2 — Detached Ed25519 attestation core

Source: `apps/api/src/plant-analysis/engine-build-attestation-signer.ts`

- Accepts only a private `KeyObject` whose asymmetric key type is Ed25519; no key generation, loading, export, persistence or transport occurs in this library.
- Requires the already-verified OIDC identity object and independently checks its issuer, audience presence, repository/owner IDs, workflow path/ref, protected branch, source SHA, event, environment subject, token ID, run ID/attempt and normalized workflow URL.
- Binds the exact OCI manifest digest/immutable URI to build-info, dependency lock, runtime contract, pinned base-image identity and toolchain.
- Creates the non-circular JCS SHA-256 attestation digest and detached Ed25519 signature compatible with the A21 registry and A22.5 runtime verifier.
- Rejects invalid signer key type, mismatched source commit, non-push identity, malformed artifact URI and invalid/reversed build timestamps.
- Tests use ephemeral in-memory keys only. No persistent key or secret is created.

This is a signing primitive, not an isolated signer service. Production safety still depends on a separate process that obtains the OIDC token directly from GitHub, verifies it using the fixed JWKS helper, loads the private key from separately controlled custody, enforces durable `jti` replay prevention, and performs independent artifact verification before calling this function. The API runtime must never receive the private key.
