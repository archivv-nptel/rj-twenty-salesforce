# Engineering Controls & Governance Inventory

## In-Repo Automated Controls

| Control | Path | Enforcement |
| --- | --- | --- |
| Fail-closed PR Evidence & Diff Validator | `scripts/ci/verify-pr-evidence.mjs` | Blocks missing PR sections, tracker auto-close keywords, `.skip`/`.only`, `continue-on-error: true`, spoofable raw headers, toy hashes, and failed/empty/skipped JSON test reports. |
| Hardened 2-Job Verification Gate | `.github/workflows/rj-twenty-salesforce-verification-gate.yml` | Runs `RJ Twenty Salesforce Policy` -> `RJ Twenty Salesforce Verification Gate` on `pull_request`, `push` to `main`, and `workflow_dispatch`. |
| Centralized Fail-Closed Auth Guard | `packages/twenty-server/src/engine/core-modules/r26-prod/security/r26-prod-auth.guard.ts` | Enforces real API key / Bearer HMAC-JWT / signed session cookie verification, DB membership lookup, RBAC, tenant isolation, and `Cache-Control: no-store`. |
| Validated Env & Secret Loader | `packages/twenty-server/src/engine/core-modules/r26-prod/security/r26-prod-env.ts` | Reads validated signing/encryption keys from `TwentyConfigService` / validated config with zero hardcoded fallback secrets. |
| Code Ownership | `.github/CODEOWNERS` | Protects `.github/workflows/`, `scripts/ci/`, `ci/`, `docs/engineering/`, `r26-prod/security/`, `AGENTS.md`, `CLAUDE.md`, and `CONTRIBUTING.md`. |
| PR Acceptance Template | `.github/pull_request_template.md` | Requires Acceptance Evidence table, negative-case proof, exact commands/results, 8-item checklist, and `Part of #<tracker>`. |

## Host-Side Activation Commands

Run these once from a local terminal with `gh auth login` (admin access on `archivv-nptel/rj-twenty-salesforce`):

```bash
# 1. Apply branch protection ruleset on main
bash ci/protect-main.sh

# 2. Install or update the pinned standing engineering guide issue
bash ci/install-standing-guide.sh
```
