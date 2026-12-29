# TSRFARM — Care-task Media Confirmation Route Review

- **Review date:** 2026-12-29
- **Repository:** `galleryabah-source/TSRFarm`
- **Reviewed route:** ID 54
- **Test file:** `apps/api/test/operations.integration.test.ts`
- **Test blob:** `bf7d5907734fae9e7493e69a3a15ae84b0aca94d`
- **Evidence code head:** `89d400bc7749387d452534d7265daf8ab52ed917`
- **API PostgreSQL integration run:** `52224191823`
- **Decision:** PostgreSQL-backed route authorization and idempotent confirmation evidence reviewed; live Storage-provider acceptance remains separate.

## Route

`POST /api/v1/tenants/:tenantId/care-tasks/:taskId/media/:assetId/confirm`

Recorded policy:
- Base permission: `care_task:complete`.
- Additional guards: field-worker assignment, upload-intent expiry/ownership and storage object validation.

## Assertions reviewed

- The field worker creates an upload intent and receives an asset ID.
- Confirmation of the valid asset returns HTTP 201 and canonical content metadata.
- Exact confirmation retries for owner, admin, farm_manager, agronomist and field_worker return HTTP 200, `replayed=true`, and the same canonical asset ID.
- Viewer confirmation is denied with HTTP 403 before the consumed upload intent can be inspected.
- A Beta owner attempting to confirm an Alpha task asset receives HTTP 404.
- Cross-tenant media gallery access is also rejected.

## Explicit limitation

The integration test temporarily replaces the global fetch/storage boundary for the upload flow. It validates API authorization, database state and idempotent confirmation behavior, but it does **not** establish successful integration with a live Supabase Storage endpoint, real signed-upload URL expiry, provider-side object metadata integrity, or production bucket policy.

The production-like staging gate must separately validate:
1. signed upload creation against the intended private bucket;
2. upload URL expiry and one-time/ownership semantics;
3. object key and tenant/task binding;
4. content-type and size enforcement at provider boundary;
5. confirmation against provider-observed object metadata;
6. denied and cross-tenant requests leave database and object storage unchanged;
7. deletion/retention policy remains consistent with append-only evidence and lifecycle archival.

Do not promote mocked Storage coverage into live provider acceptance. Do not change production Storage policy or credentials without explicit approval.
