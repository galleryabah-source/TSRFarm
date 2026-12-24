# Smart Tani AI — Implementation Roadmap

**Planning horizon:** 24 weeks  
**Baseline date:** 2026-12-09  
**Status:** Proposed; durations are planning estimates, not delivery commitments.

## 1. Strategy
Build a trustworthy agricultural operations data platform first. Add AI, weather, IoT and prediction after tenant security, field workflows, and data quality are proven.

Use a modular monolith initially, vertical slices, explicit phase exit gates, and a real grower/agronomist pilot.

## 2. Summary
| Phase | Weeks | Outcome |
|---|---:|---|
| 0. Discovery and validation | 1–2 | Approved PRD, workflows, agronomy data governance |
| 1. Platform foundation | 3–6 | Tenant-safe identity, farms, plots, crop catalog |
| 2. Monitoring and care | 7–10 | Cycles, observations, care tasks, harvest basics |
| 3. Android and offline | 11–14 | Field app, local queue, reliable synchronization |
| 4. AI and weather | 15–18 | AI screening, reviewed knowledge retrieval, weather |
| 5. IoT and analytics | 19–21 | Device ingestion, sensor view, farm analytics |
| 6. Commercial readiness | 22–24 | Plans, usage limits, security, pilot, release candidate |

## 3. Phase detail
### Phase 0 — Discovery and validation (Weeks 1–2)
**Work:** interview farmers, group admins, agronomists and farm managers; validate workflows and willingness to pay; select pilot crops/contexts; define crop/variety catalog and metric dictionary; establish knowledge-source governance; create personas, journeys, wireframes, MVP backlog and pilot baseline.
**Deliverables:** approved PRD, user journeys, acceptance criteria, crop/stage/metric data dictionary, pilot plan.
**Exit gate:** product owner and agronomy reviewer approve MVP; pilot users/cycles identified; no blocking ambiguity for schema design.

### Phase 1 — Platform foundation (Weeks 3–6)
**Work:** repository standards and CI; authentication; tenant/membership/role/permission/scope model; tenant context middleware; PostgreSQL schema/migrations; RLS and composite tenant FKs; farm/plot/crop/variety/stage/metric catalog; audit.
**Deliverables:** API foundation, web shell, migrations/seeds, OpenAPI contract, tenant-isolation suite.
**Exit gate:** cross-tenant tests pass; migration from empty DB passes; authorization/audit tests pass; no unresolved P0 security/integrity defect.

### Phase 2 — Monitoring and care (Weeks 7–10)
**Work:** planting-cycle lifecycle; observation and metric validation; media; growth timeline; versioned care templates; task schedule/assignment/completion; actual treatments distinct from planned care; harvest records.
**Deliverables:** operational web MVP, monitoring timeline, care calendar, observation workflow, E2E suite.
**Exit gate:** farm → plot → cycle → observation → task → completion passes E2E; history preserved; units validated.

### Phase 3 — Android and offline (Weeks 11–14)
**Work:** React Native vs Capacitor spike; secure mobile auth/local storage; SQLite model; offline observations/tasks; outbox/idempotency; dependency-aware sync; media retry/resume; conflict handling; notifications.
**Deliverables:** Android pilot build, offline capture, sync controls, network interruption tests.
**Exit gate:** retries create no duplicates; records survive restart; access revalidated server-side; conflicts tested.

### Phase 4 — AI and weather (Weeks 15–18)
**Work:** AI jobs/workers; image processing/provider adapter; structured output and uncertainty; human review; curated knowledge ingestion/versioning/citations; context-scoped RAG; weather adapter/provenance; advisory rules, quotas and cost monitoring.
**Deliverables:** AI Plant Doctor beta, reviewed knowledge base, weather context, model/cost telemetry.
**Exit gate:** evaluation set and reviewer process exist; uncertain output is not asserted as fact; sources traceable; quota/retry controls work.

### Phase 5 — IoT and analytics (Weeks 19–21)
**Work:** device registry/credentials; MQTT ingestion; metric/unit normalization; duplicate/out-of-order handling; device health/calibration; farm/cycle analytics; actual/estimated/predicted labels; yield and cost reporting.
**Deliverables:** sensor monitoring beta and farm performance reports.
**Exit gate:** invalid/duplicate telemetry handled; reassignment history preserved; analytics reconcile to source records.

### Phase 6 — Commercial readiness (Weeks 22–24)
**Work:** plans/entitlements/subscriptions; payment integration; usage metering; onboarding/support; security/performance review; backup restore; privacy/export/deletion; pilot UAT and release candidate.
**Deliverables:** commercial release candidate, runbooks, packaging validation, pilot report and release decision.
**Exit gate:** P0/P1 defects resolved or risk-accepted; restore demonstrated; monitoring/incident response ready; webhook idempotency tested; pilot acceptance documented.

## 4. Pilot crop set
Candidate technical test crops: chili (branching/flowering/fruiting), tomato (flowering/fruit set), rice (tillering/generative stages), maize (vegetative/flowering/grain fill). Stage definitions and targets vary by variety, region and system; agronomy specialists must validate templates.

## 5. Dependencies
- Tenant model precedes tenant-scoped modules.
- Crop/stage/metric governance precedes meaningful analytics.
- Reliable observations precede model evaluation.
- Offline contracts precede field-wide adoption.
- Knowledge provenance precedes production agronomy assistant.
- Device registry and metric dictionary precede IoT scale-out.
- Verified harvest/cost records precede credible prediction.

## 6. Governance
Weekly product/engineering review; agronomy review during crop modeling and AI; demo and acceptance per phase; ADRs for material architecture decisions; separate product, security, agronomy and infrastructure risk registers; P0/P1/P2 defect tracking.

## 7. KPIs
**Product:** tenant activation, time to first cycle/observation, weekly field users, task completion, sync success/conflict, 30/90-day retention.
**Agronomy:** observation completeness, expert agreement, uncertainty calibration, yield/area where measured, input cost/cycle, treatment outcome.
**SaaS:** MRR, conversion, churn, AI cost/tenant, storage/device cost, support burden.

## 8. Initial backlog
1. Confirm product owner and agronomy reviewer.
2. Approve MVP PRD and crop data model.
3. Establish migration framework.
4. Implement identity, tenant context and RLS.
5. Implement farms, plots, crops, varieties and cycles.
6. Implement observations and media.
7. Implement care tasks and completion.
8. Build web flows and E2E.
9. Build Android offline capture.
10. Pilot, measure and refine.

## 9. Change control
Changes to planting-cycle semantics, tenant isolation, metric units, treatment records or AI safety boundaries require an ADR and regression tests before release.

## 10. Public SaaS experience and UI/UX delivery track

The public website and authenticated application experience are now explicit roadmap deliverables. Use [PUBLIC_SAAS_UI_UX_REFERENCE.md](PUBLIC_SAAS_UI_UX_REFERENCE.md) as the primary visual and interaction reference (100% design-direction reference). This is a design priority, not a completion percentage.

### UX delivery sequence (cross-cutting track)
1. **UX-0 — Discovery and design system:** approve sitemap, personas/journeys, responsive grid, design tokens, accessibility target, component inventory, and high-fidelity desktop/mobile references.
2. **UX-1 — Public SaaS website:** landing page, feature/solution pages, pricing, about/blog/support, SEO, legal pages, clear CTA and product preview.
3. **UX-2 — Identity and onboarding:** registration, tenant create/join, email verification, login, recovery, invitation acceptance, role-safe onboarding, and E2E tests.
4. **UX-3 — Application shell:** role-aware navigation, tenant context, responsive shell, dashboard GIS-first, search/notifications, global empty/loading/error/permission states.
5. **UX-4 — Operational module UI:** implement consistent module screens along the canonical farm-to-ledger lifecycle; each screen binds to real API contracts and authorized data.
6. **UX-5 — Quality and release gate:** accessibility, responsive visual regression, browser E2E, SEO/performance, product-truth review, and product-owner acceptance.

**Dependencies and controls:** UX work may proceed in parallel with backend/security work, but it must consume approved API contracts and canonical lifecycle semantics. Pricing and entitlements must be server/configuration-backed. No fake testimonials or unverified agronomic claims. Registration and onboarding must preserve tenant isolation, RLS, least privilege, and audit. Do not merge to main or deploy production without the normal approval and CI gates.
