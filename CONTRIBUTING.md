# Contributing to `rj-twenty-salesforce`

All human contributors and AI agents must follow `docs/engineering/verification.md`, `docs/engineering/controls.md`, and `CLAUDE.md` (`AGENTS.md`).

## Non-Negotiable Rules

1. **4-Layer Production Depth:** Every feature PR must include real TypeORM entities + PostgreSQL migrations + live repositories (zero volatile in-memory Map stores in production routes), real `node:crypto` primitives, fail-closed `R26ProdAuthGuard` + dedicated Zod-validated routes (plus exact roadmap slug aliases), and mounted interactive React UI + positive/negative Jest tests.
2. **Zero Spoofable Identity Headers:** Never trust raw `x-tenant-id`, `x-actor-id`, `x-actor-roles`, or `x-actor-permissions` headers for authentication or authorization.
3. **Zero Shortcuts in CI/Tests:** Never add `it.skip`, `test.skip`, `describe.skip`, `it.only`, `test.only`, `continue-on-error: true`, or unresolved `TODO`/`FIXME` in added source lines.
4. **Master Tracker Safety:** Always reference Issue `#1` or Issue `#2` using `Part of #1 (<FEATURE_IDs>)` or `Part of #2 (<FEATURE_IDs>)`. Never use `Closes`, `Fixes`, or `Resolves` on master tracker issues.
5. **Draft Until Complete:** Keep incomplete PRs in Draft until all 8 items in `.github/pull_request_template.md` and `RJ Twenty Salesforce Verification Gate` pass.
