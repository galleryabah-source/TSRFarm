# A22.1 — Deterministic Dependency Locking

**Status:** bootstrap workflow and lockfile verifier committed; generated lockfiles pending successful GitHub Actions run. Do not switch production CI to `npm ci` until both committed lockfiles exist.

## Scope

- API package: `apps/api/package.json`.
- Offline sync package: `apps/sync-client/package.json`.
- Pin lockfile generator to npm 10.9.4 and Node.js 22.
- Generate npm lockfile v3 with lifecycle scripts disabled.
- Validate package identity, root dependency specifications, canonical npm registry URLs and integrity digests.
- Prove both lockfiles work with clean `npm ci --ignore-scripts` installs.
- Commit only the two lockfiles to the isolated A22 feature branch.

## Controlled bootstrap

Workflow: `.github/workflows/bootstrap-npm-lockfiles.yml`.

It runs only for the `feature/plant-analysis-a22-*` branch family when the bootstrap workflow or either package manifest changes. It can also be manually dispatched with an explicitly validated feature branch. The job has contents-write permission only because it must commit the generated lockfiles; package lifecycle scripts are disabled during generation and clean installation.

The generated lockfiles are accepted only if `scripts/dependencies/verify-npm-lockfiles.mjs` passes and both clean installs complete. The workflow commits only `apps/api/package-lock.json` and `apps/sync-client/package-lock.json`.

## Next acceptance gate

After the lockfile commit exists:
1. Verify both lockfiles are present and inspect the exact diff.
2. Change API, PostgreSQL integration and browser E2E workflows from `npm install --no-package-lock` to `npm ci`.
3. Run the verifier before dependency installation.
4. Run exact-head API build/unit, PostgreSQL integration and Browser Sync E2E checks.
5. Only then mark A22.1 accepted.

No dependency version ranges are rewritten in package manifests in this gate. No production deploy, database migration, signing-key creation or engine attestation admission is included.
