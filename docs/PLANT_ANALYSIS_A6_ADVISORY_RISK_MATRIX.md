# A6 Advisory Risk Matrix

**Version:** `a6-risk-matrix-v1`  
**Status:** Draft; product-owner and qualified agronomy-lead approval required.

| Class | Permitted initial behavior | Mandatory control | Execution |
|---|---|---|---|
| R0 Informational | Explain recorded evidence, provenance, uncertainty and missing context | Cite exact A1/A2/A3 references; no unsupported claim | No field action |
| R1 Low-risk observation | Suggest recording a new observation, photo or measurement | Explicit user acknowledgement; bounded time window; no treatment | Monitoring only |
| R2 Context-sensitive practice | Not enabled in initial runtime | Qualified agronomist review and local evidence approval | Disabled |
| R3 Regulated/high impact | Not enabled | Separate regulatory, agronomy and operational governance | Prohibited in A6 |
| R4 Emergency/safety | Escalation only | Refer to competent authority or qualified specialist | Prohibited in A6 |

## Fail-closed conditions

Any one of the following blocks advisory creation or approval:
- A5 validation missing or invalid.
- A4 review absent, hash mismatch, rejected, more evidence required or escalated.
- A4 review does not bind to the exact run result hash.
- Unresolved A2 knowledge conflict.
- Missing required crop, variety, stage, region, soil or climate applicability.
- Required evidence stale, invalid, contradictory or outside the A1 snapshot.
- Source claim/revision inactive, superseded, unapproved or outside effective dates.
- Risk classification unknown or inconsistent.
- Advisory references an unapproved class, action, input, dosage or regulated activity.
- Tenant, cycle, plot, actor or membership identity mismatch.

## Action allowlist for initial scope

- `explain_evidence` — R0, information only.
- `request_observation` — R1, new canonical observation must be recorded by an authorized user.
- `request_measurement` — R1, no prescriptive thresholds unless approved source-backed context exists.
- `request_expert_or_lab_review` — R1/R4 escalation; no claim of diagnostic sufficiency.
- `escalate_to_competent_authority` — R4 only.

All other actions are denied by default. Do not use string matching alone as a safety classifier; future runtime must use a closed typed action catalogue and server-owned policy mapping.

## Mandatory approval envelope

A future approval must bind exact hashes for advisory revision, A3 result, A4 review and policy version; tenant and resource identity; actor membership and role; timestamp; explicit decision; rationale; and source claim/revision manifest. Approval expires when the advisory expires or any bound input changes.

## Observability

Record reason codes and audit events for blocked, approved, rejected, acknowledged, expired and withdrawn advisories. Do not log private media paths, credentials, unnecessary personal data or full confidential reports. Monitor rates of abstention, stale evidence, source conflict, review rejection and policy denials without converting those rates into agronomic efficacy claims.
