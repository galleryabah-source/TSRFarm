# A4 Human Review — Operating SOP

**Version:** a4-review-sop-v1  
**Status:** Draft for product-owner and qualified agronomy-lead approval  
**Applies to:** TSRFARM plant-analysis A3 runs and A4 immutable review ledger

## 1. Roles and separation of duties

1. Only an active tenant membership with role `agronomist` may submit an A4 review.
2. A reviewer must not review an analysis run they created.
3. Owner, admin, farm manager and field worker roles may read review history only when their normal tenant read permission permits it; they do not inherit agronomy authority.
4. The organization must verify reviewer qualifications, scope of practice, training and any required professional credential outside the application. A role claim alone is not proof of professional licensing.

## 2. Review preparation

Before submitting a review, the agronomist must:
- Confirm tenant, farm, plot, crop, variety, historical stage and analysis reference.
- Inspect the exact A1 snapshot date, provenance hashes, A2 applicability and A3 engine/rule-set versions.
- Inspect supporting and contradicting evidence, evidence quality, stale/unknown indicators, source citations and stated limitations.
- Check whether critical context is absent, including local climate, soil, lab results, water regime, media interpretation or field inspection.
- Distinguish observed facts from grower statements, inferred context and unverified media interpretation.

Do not treat a model/rule output, a source claim, or a candidate label as proof of a confirmed diagnosis.

## 3. Decision criteria

- `differential_accepted`: accept only as an evidence-supported differential shortlist. Select one or more actual candidates and cite evidence IDs. This is not a diagnosis confirmation.
- `differential_rejected`: use when the current differential is materially unsupported, inapplicable or misleading. Explain which evidence or applicability issue drives rejection.
- `more_evidence_required`: use when evidence is missing, stale, low quality, contradictory or not discriminating. Specify the next observation, measurement, sample or field inspection in the rationale.
- `escalated_for_expert`: use when the case is outside reviewer competence, high-risk, unresolved, potentially regulated, or requires laboratory/specialist interpretation.

A review must not authorize pesticide, fertilizer, medicine, dosage, irrigation changes, disposal, or any other treatment. It must not create care tasks or alter canonical plant-health records.

## 4. Evidence and documentation

- Rationale must be factual, concise and traceable; record what was observed, what remains uncertain and why the decision follows.
- Select only candidate codes and evidence IDs returned by the exact immutable run.
- Do not include personal data, unnecessary contact details, or sensitive information in rationale.
- If new evidence is needed, record it through the normal canonical observation/sample workflow, then capture a new A1 snapshot and new A3 run. Never edit the old snapshot or review.
- Do not upload third-party confidential reports unless the tenant has a lawful basis and the configured media/data controls permit it.

## 5. Conflicts of interest and escalation

A reviewer must disclose any financial, family, supplier, input-sales or other material conflict. Do not review a case where independence is compromised; escalate to another qualified agronomist. The platform's self-review restriction is a minimum technical control, not a complete conflict-of-interest system.

Escalate immediately when:
- Human, animal, food-safety or environmental harm may be imminent.
- The suspected issue is regulated or requires official reporting.
- A high-risk chemical, disease outbreak or quarantine issue may be involved.
- Evidence is contradictory or the case falls outside the reviewer's competence.

Use relevant local authorities or qualified specialists for regulated and emergency matters.

## 6. Corrections, appeals and audit

A4 review records are immutable. A correction is a new review event with a new idempotency key; until a structured supersedes-review field is introduced, the reviewer must identify the earlier review ID in the rationale and explain the correction. The application must retain the prior event and display the sequence. A tenant may request a separate appeal/escalation process; this SOP does not itself create an appeal endpoint.

Review history must be access-controlled, tenant-isolated, backed up and retained according to an approved retention schedule. Access, export, retention and deletion exceptions require privacy/legal approval. Do not promise deletion where an audit/legal retention obligation applies.

## 7. Release and operating approval

Before production activation, the product owner and qualified agronomy lead must approve:
- Decision vocabulary and UI interpretation.
- Reviewer qualification and onboarding requirements.
- Conflict-of-interest, escalation and correction SOP.
- Evidence quality definitions and crop/region-specific review checklists.
- Privacy, retention, export and incident handling.

This SOP is draft policy, not legal, licensing or crop-specific agronomic advice. No production diagnosis or treatment workflow is authorized by this document.
