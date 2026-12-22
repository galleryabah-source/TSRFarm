# ADR 0002: Continuous Intelligence & Maintenance Engine

- **Status:** Accepted as design direction; implementation staged
- **Date:** 2026-12-09
- **Decision owners:** Product owner and technical owner
- **Related:** ADR 0001 multi-tenant PostgreSQL

## Context
TSRFarm requires ongoing technical maintenance and a broad, evidence-based agricultural knowledge base. Unrestricted self-modification would create unacceptable risks to tenant data, production availability, and agronomy safety.

## Decision
Adopt a Continuous Intelligence & Maintenance Engine (CIME) with **hybrid autonomy** and human governance.

1. Monitoring, scans, backup verification, tests and report generation run automatically.
2. Knowledge ingestion creates quarantined drafts; production retrieval uses approved, versioned content only.
3. Code and dependency repairs are proposed as branches/PRs and verified in CI/staging.
4. Production schema/data/security/deployment changes require human approval.
5. High-impact agronomy claims require qualified review and current jurisdictional evidence.
6. Workers use separate least-privilege identities; AI agents do not receive unrestricted production credentials.
7. All jobs, findings, approvals, publications and releases are auditable.

## Knowledge scope
All crop groups: food crops, horticulture, fruits, plantation, spices, medicinal/aromatic, ornamentals, forestry/agroforestry and additional locally relevant cultivated plants.

## Consequences
Positive: safer continuous operations, traceable knowledge, controlled repair automation and clear accountability.

Trade-offs: additional workflow, storage, reviewer workload and infrastructure cost. Start with read-only monitoring and knowledge quarantine before implementing autonomous repair actions.

## Rejected alternatives
- Fully manual maintenance: too slow and inconsistent for continuous monitoring.
- Fully autonomous production modification: unacceptable integrity, security and agronomy risk.
- AI-only knowledge publication: insufficient evidence and regulatory control.
