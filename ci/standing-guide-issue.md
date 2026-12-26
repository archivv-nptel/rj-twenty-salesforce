# Standing Engineering & 4-Layer 100% Production Guide (`rj-twenty-salesforce`)

All contributors and automated agents working on `archivv-nptel/rj-twenty-salesforce` (Issue #1 `R26-F01`–`R26-F40` and Issue #2 `R26-F41`–`R26-F80`) must satisfy the 4-layer production standard documented in `docs/engineering/verification.md`:

1. **Layer 1:** Real TypeORM entities + PostgreSQL SQL migrations (`IF NOT EXISTS`) + live TypeORM repositories (zero volatile in-memory `Map` runtime stores in production routes).
2. **Layer 2:** Real `node:crypto` primitives (HMAC-SHA256, AES-256-GCM, SHA-256, `timingSafeEqual`), per-tenant isolation, `Idempotency-Key`, optimistic locking (`expectedVersion` -> `409`), immutable usage ledgers, cascading deletes, Kahn's DAG validation, CloudEvents 1.0, and SSE streaming.
3. **Layer 3:** Centralized fail-closed `R26ProdAuthGuard` wired to real DB API key & workspace membership lookups + validated env secrets (zero spoofable raw headers, zero hardcoded secrets) + 1 dedicated Zod-validated REST route per feature plus exact roadmap slug aliases.
4. **Layer 4:** Mounted interactive CRUD React UI in `packages/twenty-front` (`/r26-prod`) + 100% passing positive and negative Jest suites verified via `scripts/ci/verify-pr-evidence.mjs`.

Always use `Part of #1` or `Part of #2` — never `Closes #1` / `Fixes #1` / `Closes #2` / `Fixes #2`.
