# Verification Standards & 4-Layer 100% Production Gate

Every feature branch and pull request in `archivv-nptel/rj-twenty-salesforce` must meet all four production layers and pass every local and CI verification check with zero errors and zero warnings.

## 1. Exact 100% 4-Layer Completion Checklist

1. **Layer 1 — Real Persistence, PostgreSQL Migration & Live TypeORM Repositories**
   - Normalized TypeORM entities in `packages/twenty-server/src/engine/core-modules/r26-prod/entities/` with primary keys, optimistic `version` column, and composite `(tenant_id, ...)` indexes.
   - Exact PostgreSQL SQL migration files using idempotent `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` DDL.
   - Live TypeORM repository classes calling `repository.save`, `findOne`, `find`, `update`, and `delete` directly.
   - **Forbidden:** Volatile in-memory `Map`/array runtime stores inside production API routes.

2. **Layer 2 — Complete Domain Logic, Real Cryptography & Concurrency**
   - `node:crypto` cryptography only: HMAC-SHA256, AES-256-GCM, SHA-256, and `timingSafeEqual`.
   - Strict per-tenant isolation: composite `(tenantId, resourceId)` scoping, per-tenant degraded-mode sets (`Set<string>`), sliding-window circuit breakers (5 failures / 30s), and per-tenant adaptive token-bucket rate limiters (`429`).
   - `Idempotency-Key` deduplication (`201` fresh, `200` replay, `409` payload mismatch), optimistic locking (`expectedVersion` -> `409`), immutable usage/quota ledgers (`DELETE` never refunds consumed budget), cascading deletes preventing record resurrection, server-measured latency (`performance.now()`), Kahn's DAG cycle validation, CloudEvents 1.0 envelopes, and SSE (`text/event-stream`) where specified.

3. **Layer 3 — Fail-Closed Server-Side Auth, Validated Env & Dedicated Zod Routes**
   - Centralized `R26ProdAuthGuard` wired to real `ApiKeyEntity` SHA-256 lookup, `UserWorkspaceEntity` membership verification, and validated `APP_SECRET` / `R26_SIGNING_SECRET` config (zero hardcoded secrets).
   - Never trust spoofable raw identity/role headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`).
   - One dedicated Zod-validated REST controller/route per feature PLUS exact roadmap slug alias routes.
   - Fail-closed HTTP responses (`400`, `401`, `403`, `404`, `409`, `429`, `200`, `201`) with `Cache-Control: no-store`.

4. **Layer 4 — Mounted Interactive UI & Positive/Negative Regression Suite**
   - Interactive React CRUD components wired via live authenticated `fetch()` (loading, empty, error, degraded, and success states) mounted in `packages/twenty-front`'s workspace router (`/r26-prod`).
   - Positive and negative Jest tests covering live TypeORM repository calls, real auth resolution, all Zod routes and aliases, security invariants, and UI state transitions.

## 2. Exact Baseline Commands

```bash
# 1. Formatter check
./node_modules/.bin/oxfmt --check <touched-files>

# 2. Type-aware / repo lint (0 errors, 0 warnings)
./node_modules/.bin/oxlint --disable-nested-config <touched-files>

# 3. Strict TypeScript check (0 errors)
./node_modules/.bin/tsc --noEmit -p packages/twenty-server/tsconfig.r26-prod.json

# 4. Jest suite with JSON report (100% pass, 0 failed, 0 skipped)
(cd packages/twenty-server && ../../node_modules/.bin/jest \
  src/engine/core-modules/r26-prod \
  --runInBand --no-cache --json --outputFile=/tmp/r26-prod-jest-report.json)

# 5. Fail-closed PR evidence & test-report gate
node scripts/ci/verify-pr-evidence.mjs \
  --test-report /tmp/r26-prod-jest-report.json
```

## 3. Master Tracker Safety Rule

Never write `Closes #1`, `Fixes #1`, `Resolves #1`, `Closes #2`, `Fixes #2`, or `Resolves #2` in commit messages or PR descriptions. Always use:

```text
Part of #<tracker> (<FEATURE_IDs>)
```
