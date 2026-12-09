# Engineering Standards

## 1. Proposed repository structure
```text
apps/
  web/                 # Next.js web client
  android/             # React Native or Capacitor client
  api/                 # Node.js API
  worker/              # Background jobs
  admin/               # Platform operations UI
packages/
  database/            # SQL migrations, schema, seeds
  contracts/           # OpenAPI and shared contracts
  shared/              # Shared utilities/types
  agronomy/            # Domain rules and validators
  validation/          # Runtime validation
  ui/                  # Shared design system
services/
  ai-engine/
  weather-engine/
  iot-engine/
  notification-engine/
infrastructure/
  docker/
  postgres/
  redis/
  mqtt/
  monitoring/
docs/
tests/
```

Treat this as a target structure. Do not add empty packages until implementation requires them.

## 2. Domain boundaries
Identity/tenancy; farm/plot; crop catalog; planting cycle; monitoring; care/treatment; AI/knowledge; weather; IoT; harvest/economics; SaaS billing; audit/reporting.

Modules communicate through explicit application services/contracts, not arbitrary cross-module database writes.

## 3. TypeScript and API
- Enable strict TypeScript.
- Validate all input at runtime.
- Use OpenAPI as contract.
- Use explicit DTOs; do not expose ORM records directly.
- Use stable error codes and correlation IDs.
- Version breaking APIs.
- Paginate and limit list queries.

## 4. Database
- Numbered SQL migrations.
- No ad-hoc production DDL.
- Review indexes using actual query plans.
- Use transactions for multi-record operations.
- Use optimistic locking for mutable conflicting updates.
- Preserve historical observation/treatment records.
- Add RLS and cross-tenant tests for every tenant-owned table.

## 5. Testing
- Unit tests for domain rules/calculations.
- PostgreSQL integration tests.
- Multi-tenant isolation tests with at least two tenants.
- API contract tests.
- Critical-journey E2E.
- Offline sync/retry/conflict tests.
- Worker retry/idempotency tests.
- Expert-reviewed AI evaluation tests.
- Load tests for telemetry and media.

## 6. CI quality gates
1. Format and lint.
2. Type-check.
3. Unit tests.
4. Migration validation.
5. PostgreSQL integration tests.
6. Tenant security tests.
7. Build.
8. E2E smoke tests.
9. Dependency and secret scanning.

## 7. Git workflow
- Short-lived feature branches.
- Pull requests for changes.
- Required CI/review before merge.
- Keep main releasable.
- Descriptive commit messages.
- Architecture Decision Records for material changes.
- Tag releases and retain migration/version metadata.

## 8. Observability
Use structured logs with request/job IDs. Do not log credentials, private media URLs, secrets or unnecessarily sensitive prompts. Monitor API, DB, queue, AI, mobile sync, IoT and storage.

## 9. Definition of done
A feature is complete only when requirements are met; authorization and tenancy tested; migrations documented; relevant tests pass; failure handling and observability exist; loading/empty/offline states are implemented; docs/contracts updated; and no unresolved P0 defect remains.