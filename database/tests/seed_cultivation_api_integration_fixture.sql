-- Test-only crop stage and metric used by cultivation API integration tests.
INSERT INTO growth_stages (id,crop_id,code,name,sequence_no,description)
SELECT '30000000-0000-4000-8000-000000000001', id, 'ci-stage-active', 'CI Active Stage', 1, 'CI-only fixture'
FROM crops WHERE code='rice'
ON CONFLICT (id) DO NOTHING;

-- Deliberately belongs to a different crop than the rice cycle in the API test.
INSERT INTO crop_metrics (id,crop_id,code,name,value_type,canonical_unit,description)
SELECT '30000000-0000-4000-8000-000000000003', id, 'ci-maize-height', 'CI Maize Height', 'number', 'cm', 'CI-only cross-crop rejection fixture'
FROM crops WHERE code='maize'
ON CONFLICT (id) DO NOTHING;

INSERT INTO crop_metrics (id,crop_id,code,name,value_type,canonical_unit,description)
SELECT '30000000-0000-4000-8000-000000000002', id, 'ci-plant-height', 'CI Plant Height', 'number', 'cm', 'CI-only fixture'
FROM crops WHERE code='rice'
ON CONFLICT (id) DO NOTHING;
