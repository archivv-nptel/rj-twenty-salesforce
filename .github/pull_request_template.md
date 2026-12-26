## Summary

<!-- Keep this PR in Draft until every checklist item below is checked and verified. -->
<!-- Master Tracker Rule: NEVER use Closes/Fixes/Resolves on #1 or #2. Always use Part of #<tracker>. -->

- **Tracker Reference:** `Part of #1 (R26-FXX)`
- **Scope:**

## Acceptance Evidence

| Layer | Deliverable / File(s) | Verification Result |
| --- | --- | --- |
| Layer 1 — Real Persistence | TypeORM entities, PostgreSQL SQL migration, live repositories | |
| Layer 2 — Domain & Crypto | `node:crypto` primitives, per-tenant isolation, idempotency, locking | |
| Layer 3 — Auth & Zod Routes | `R26ProdAuthGuard`, validated env secrets, dedicated Zod routes + aliases | |
| Layer 4 — Mounted UI & Tests | Mounted `/r26-prod` React CRUD UI + positive/negative Jest suite | |

## Negative-Case & Before-Fix Proof

- **Unauthenticated / Spoofed Headers (`401`):**
- **Cross-Tenant / Insufficient Role (`403`):**
- **Validation / Optimistic Conflict / Rate Limit (`400` / `409` / `429`):**

## Exact Verification Commands & Results

```bash
./node_modules/.bin/oxfmt --check ...
./node_modules/.bin/oxlint --disable-nested-config ...
./node_modules/.bin/tsc --noEmit -p packages/twenty-server/tsconfig.r26-prod.json
(cd packages/twenty-server && ../../node_modules/.bin/jest ... --runInBand --no-cache --json --outputFile=/tmp/report.json)
node scripts/ci/verify-pr-evidence.mjs --test-report /tmp/report.json
```

## Mandatory Checklist

- [ ] No volatile in-memory `Map`/array runtime stores in production API routes
- [ ] No hardcoded signing secrets or spoofable raw identity/role headers
- [ ] Dedicated Zod-validated REST route per feature plus exact roadmap slug alias
- [ ] Mounted interactive CRUD UI in `packages/twenty-front` with authenticated `fetch()`
- [ ] Formatter (`oxfmt --check`) and linter (`oxlint`) pass with 0 errors and 0 warnings
- [ ] Strict TypeScript check (`tsc --noEmit`) passes with 0 errors
- [ ] Positive and negative Jest tests pass 100% (0 failed, 0 skipped) and JSON report passes `verify-pr-evidence.mjs`
- [ ] Commit messages and PR body use `Part of #<tracker>` (never `Closes`/`Fixes`/`Resolves` on master trackers)
