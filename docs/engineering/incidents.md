# Engineering Incidents & Root-Cause Audit Catalog

This catalog documents concrete architectural, security, and workflow defects discovered during the Phase 0 audit of `archivv-nptel/rj-twenty-salesforce` and the permanent controls installed to prevent recurrence.

## INC-001: Volatile In-Memory `Map` Runtime Stores in Earlier Feature Branches
- **Scope:** Earlier local branches `feat/issue-1-r26-f01`..`f40` stored entity state in process-local `Map` instances inside NestJS services instead of wiring to TypeORM PostgreSQL repositories.
- **Impact:** Complete state loss on restart, broken horizontal scaling, and lack of real SQL persistence/optimistic locking.
- **Permanent Control:** Layer 1 rule in `docs/engineering/verification.md` + `TypeORM` entity/migration/repository injection in `packages/twenty-server/src/engine/core-modules/r26-prod/`.

## INC-002: Spoofable Raw Identity & Role Headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`)
- **Scope:** Earlier controllers accepted caller-supplied `x-tenant-id` / `x-actor-id` headers directly without server-side credential verification.
- **Impact:** Horizontal privilege escalation (cross-tenant IDOR) and role spoofing.
- **Permanent Control:** Centralized fail-closed `R26ProdAuthGuard` (`r26-prod-auth.guard.ts`) + automated diff rejection in `scripts/ci/verify-pr-evidence.mjs`.

## INC-003: Missing Mounted Interactive Frontend Pages (`packages/twenty-front`)
- **Scope:** Earlier branches delivered backend controllers without mounted React CRUD pages in `packages/twenty-front`.
- **Impact:** Features were unreachable from the Twenty workspace application shell.
- **Permanent Control:** Layer 4 rule requiring interactive CRUD UI mounted inside `useCreateWorkspaceAppRouter.tsx` (`/r26-prod`).

## INC-004: Unsafe `pull_request_target` Workflows in Upstream CI
- **Scope:** Five inherited workflows in `.github/workflows/` (`ci-sensitive-paths-approval.yaml`, `ci-utils.yaml`, `external-contributor-pr-auto-draft.yaml`, `pr-review-dispatch.yaml`, `preview-env-dispatch.yaml`) trigger on `pull_request_target`.
- **Impact:** Startup failures on fork/untrusted PRs and elevated-token risk if untrusted code is checked out.
- **Permanent Control:** New hardened read-only `.github/workflows/rj-twenty-salesforce-verification-gate.yml` using `pull_request` only, pinned commit SHAs, `persist-credentials: false`, `step-security/harden-runner`, and `permissions: contents: read`.

## INC-005: Missing Governance Files (`CODEOWNERS`, PR Template, `CONTRIBUTING.md`)
- **Scope:** Base snapshot `1aaba788` lacked `.github/CODEOWNERS`, `.github/pull_request_template.md`, `CONTRIBUTING.md`, and fail-closed PR evidence checks.
- **Permanent Control:** Added in Phase 0 foundation commit `chore/engineering-standards-ci-and-verification-gate` alongside `ci/main-rules.json` and `ci/protect-main.sh`.
