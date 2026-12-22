# TSRFarm delivery progress UI — product and security contract

- Status: Proposed
- Placement: private engineering workspace, separate from tenant-facing farm operations
- Related UI foundation: PR #36

## Current answer

The application already has an operational UI foundation: tenant-aware dashboard shell, farm/plot/crop-cycle workspace, observation capture, operations workspace and browser sync status. It is not yet a delivery-progress dashboard for the TSRFarm engineering roadmap.

Engineering progress must not be displayed inside the ordinary farm tenant workspace. Tenant users should see farm operations, not internal branch names, security findings, CI runs, deployment gates, or incomplete engineering work.

## Intended UI

Create a separately authorized Engineering Delivery view with:
- Overall project completion percentage and timestamp of last evidence refresh.
- Four workstream cards: Core Agriculture, Web & Mobile, Agronomy Intelligence, CIME & Security.
- Per-workstream stage, accepted deliverables, blocked items and next acceptance gate.
- PR / commit references and CI evidence (workflow, run, exact head SHA, conclusion).
- Explicit states: not_started, in_progress, blocked, ci_passed, accepted.
- Evidence freshness and source link for every claim of completion.
- Release gate checklist: migration order, API contract, RLS/ACL, end-to-end integration, UAT and deployment approval.

## Data integrity contract

- Never infer percentage from commit count, PR count, elapsed time or number of files.
- Overall percentage is a governed estimate with a documented denominator and acceptance criteria.
- A CI result is valid only for the exact commit SHA shown.
- CI passed is not the same as accepted, production ready or deployed.
- Pending, queued, cancelled, stale or missing workflow runs must not render as PASS.
- Every progress item has evidence_ref, head_sha, checked_at, status and owner.
- If evidence is stale or unavailable, show unknown / needs_refresh, not green.
- Do not expose secrets, internal environment variables, tenant identifiers, private URLs or security-sensitive diagnostic payloads.

## Authorization and architecture

- Do not expose the engineering view through ordinary tenant membership.
- Require a dedicated platform-level permission and server-side authorization check.
- Do not trust client-supplied role claims, route hiding or static frontend flags.
- Use a dedicated read model/API with least-privilege database access; no client direct reads of GitHub credentials or CI provider secrets.
- Keep engineering progress data separate from tenant/farm business data.
- If the repository does not yet have a platform-level operator identity and permission boundary, keep the view out of the deployed application until that boundary exists.

## Acceptance gates

1. Platform-level identity and authorization design approved.
2. Engineering progress data schema and evidence freshness rules approved.
3. API read model returns only authorized, non-secret progress evidence.
4. UI shows exact SHA and run status with clear stale/unknown handling.
5. Tests prove tenant users cannot access the engineering view or its API.
6. UAT confirms responsive behavior and that no internal engineering information appears in tenant screens.

## Non-goals

- No public project dashboard.
- No engineering status embedded in farm operational KPIs.
- No fake live CI status or hard-coded green badges.
- No direct CI/GitHub credentials in the browser.
- No change to the canonical agriculture lifecycle or tenant data model.

## Current maturity

Operational tenant UI: foundation exists and is API-backed for the existing farm workspace.
Engineering delivery UI: not implemented. It is intentionally gated on platform-level authorization and a trusted progress evidence source.