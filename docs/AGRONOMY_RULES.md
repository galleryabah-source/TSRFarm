# Agronomy Knowledge and Recommendation Governance

**Status:** Product safety and data-quality baseline

## 1. Purpose
Smart Tani AI must distinguish field observations, reviewed reference knowledge, agronomy rules, model inferences, and human-approved recommendations. Advice is context-dependent; crop name alone is insufficient context.

## 2. Context requirements
Where relevant, consider crop species/variety, growth stage, planting date, production system, locality/elevation/season, soil/media and tests, irrigation/drainage, plant population/spacing, prior inputs, symptom pattern, weather and measurement calibration.

Missing critical context must lower confidence and prompt questions or inspection rather than invented precision.

## 3. Knowledge source registry
Record source ID/title, author/publisher, publication and retrieval dates, URL/document reference, crop/variety/region/system applicability, evidence type, review status, reviewer, effective/superseded status, and citation locator.

Prefer official agricultural research/extension publications, peer-reviewed work, validated local trials, and current regulatory/label sources for regulated inputs.

## 4. Recommendation contract
Each recommendation should state observed evidence, possible interpretations, confidence/uncertainty, alternatives, missing information, next inspection/measurement, proposed action and rationale, applicability/limitations, source references, expert-review requirement, version/date and follow-up plan.

Label outputs as observation, hypothesis, estimate, forecast or recommendation.

## 5. Nutrient management
- Never infer precise fertilizer dose solely from plant age.
- Prefer soil/media tests, crop demand, target yield, previous inputs, formulation and local validated recommendations.
- Record nutrient/formulation, product concentration, quantity, area, method and unit.
- Separate recommended application from actual application.
- Flag incompatibility, phytotoxicity, salinity, pH and over-application only where supported by reviewed knowledge.

## 6. Pest and disease screening
- Image classification is screening, not definitive diagnosis.
- Ask about symptom distribution, plant age, leaf surfaces, stems/roots/fruit, weather and neighboring plants.
- Consider abiotic and nutrient disorders as alternatives.
- Escalate uncertain or consequential cases for field/lab inspection.
- Preserve diagnosis history and human review.

## 7. Chemical and regulated-input safety
Recommendations must rely on current applicable registration and label directions, crop/target authorization, dose, method, pre-harvest/re-entry intervals, PPE, environmental restrictions and local rules. Never invent product, dose, mix or interval. If verification is unavailable, provide safe inspection/IPM steps and refer to a qualified local expert.

## 8. Irrigation
Consider soil/media, crop stage, root zone, water source, weather, drainage and sensor calibration. A moisture reading without sensor type, location, depth and calibration cannot establish universal thresholds.

## 9. AI evaluation
- Build crop- and region-representative evaluation sets.
- Measure precision/recall by class and severity.
- Track false negatives/positives.
- Evaluate calibration and abstention.
- Use agronomist review.
- Monitor model drift.
- Preserve model and input provenance.
- Do not use tenant data for cross-tenant model training without proper authorization/consent.

## 10. Human review
Agronomists should be able to confirm, reject or mark uncertain; add evidence; correct crop/stage context; request inspection; record follow-up outcomes; and flag outdated/inapplicable sources.

## 11. Metric interpretation and recovery signals

- A numeric increase or decrease is a measurement delta, not a benefit label.
- Metric directionality is crop-, variety- and growth-stage-dependent. Do not infer a universal direction from the metric name.
- The curated catalog defaults to `observe_only`. Directional interpretation, target ranges and stable bands require an explicit approval record with a source reference, reviewer and review timestamp.
- If no current approved interpretation matches the crop and variety, the intelligence layer must present the raw trend neutrally and state that agronomic direction is unknown.
- Recovery interpretation must use the growth-stage snapshot stored on the observation. An explicit stage supplied with a backdated/offline observation is validated against the cycle crop; otherwise the API may infer the current stage only when the stage-change event became effective no later than the observation timestamp. Historical observations whose stage is unknown remain stage-agnostic; never substitute the cycle's current stage for historical context. Stage-specific catalog entries may only match observations with the same recorded stage. Stage-agnostic approved entries may be used only when their effective date and variety scope match the observation.
- Do not extrapolate beyond the approved applicability window or substitute a broader crop-level rule when a more specific reviewed rule conflicts.
- Recovery summaries must retain observation dates, task linkage, measurement units, source provenance and human outcome assessments. Missing follow-up evidence must remain visible as missing, not be imputed.
