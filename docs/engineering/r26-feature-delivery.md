# Deliver an R26 feature from its original split

Work on one existing feature head at a time. Keep both histories by merging the current main branch into that head. Use the actual issue entry, PR handoff and frontend request template as three independent inputs to acceptance. Preserve the source diff and leave #1 and #2 open.

## Reference implementation

PR #46 adds an allowlisted expression compiler, enforces the declared dependency graph and stores the resulting plan and computed fields under the workspace. The evaluator accepts arithmetic, comparisons, quoted text, boolean literals and numeric bindings. It rejects calls, property access, collisions, invalid result types, missing bindings and nonfinite arithmetic. Updates re-evaluate the whole bounded graph. The 15 ms target covers evaluation alone. The digest covers the expression definitions, plan, bindings and results. No user expression is evaluated as JavaScript or interpolated into SQL.

## Port the controller and domain rules

1. For an untouched original split, run `node scripts/r26/migrate-stack.mjs --write --register F42` with the relevant feature number. The transformer only accepts exact audited inputs. If the source has diverged, reconcile changes manually. Check the provider, controller, primary route and exact alias in the foundation module.
2. Apply `@UseGuards(R26WorkspacePermissionGuard)` on the controller and keep method-specific checks. Never derive workspace, role or actor from the payload. Require server-issued credentials and use the member CSRF header on mutating cookie requests. Check stale saves and revocation.
3. Move the fixture-dependent spec to the same directory with the suffix `.pg-spec.ts`. Keep pure domain tests in `.spec.ts`. The database runner executes both. Add an entry to the contracts list in `packages/twenty-server/scripts/verify-r26-postgres.ts` and supply any feature-specific inputs as necessary. Add behavior-specific assertions for persisted effects. Do not publish credentials or use a test database for production.
4. Use the authenticated tenant repository for every mutation. Await resilience calls, bind the replay key to validated input, and use the committed record for responses. Inspect event counts, audit material and quota after failure. State change notifications are local post-commit events. External delivery requires #17.
5. Check the mounted console with the real server and ephemeral PG16 database. Test a valid edit, conflict, stream and delete, and check that failed requests leave no partially committed record. Exercise distinctive UI and business paths beyond the shared contract.

## Run before publishing

Use the pinned Node and Yarn versions. Build twenty-shared first. Set R26_TEST_DATABASE_URL to a disposable local PostgreSQL 16 administrator connection. The harness creates and removes its own database and role. Install Playwright Chromium or set R26_CHROMIUM_PATH to the installed binary.

```sh
yarn install --immutable
yarn nx build twenty-shared --skip-nx-cache
./node_modules/.bin/oxfmt --check scripts/ci packages/twenty-server/src/engine/core-modules/r26-prod
./node_modules/.bin/oxlint --disable-nested-config scripts/ci packages/twenty-server/src/engine/core-modules/r26-prod
./node_modules/.bin/tsc --noEmit -p packages/twenty-server/tsconfig.r26-prod.json
(cd packages/twenty-server && R26_LIVE_BROWSER=1 node -r ts-node/register/transpile-only -r tsconfig-paths/register scripts/verify-r26-postgres.ts --jest src/engine/core-modules/r26-prod --json --outputFile=/tmp/r26-server.json)
(cd packages/twenty-front && ../../node_modules/.bin/jest --config jest.r26-prod.config.mjs --runInBand --no-cache --json --outputFile=/tmp/r26-front.json)
(cd packages/twenty-e2e-testing && node scripts/verify-r26-browser.mjs)
node scripts/ci/verify-pr-evidence.mjs --test-report /tmp/r26-server.json
node scripts/ci/verify-pr-evidence.mjs --test-report /tmp/r26-front.json
```

Record counts, negative cases, exact head and workflow outcomes in the PR. Retarget to main before publishing the reviewed head. Merge only after its prerequisite has landed and the current head passes CI. Recheck for base or head movement. Roll back by reverting the individual merge and preserving tenant data. Never reverse the shared foundation migration to remove a single controller. Configure APP_SECRET or the separate signing and encryption keys through deployment secrets before enabling writes.

## Reference changes for the next feature

| Problem | Example to inspect | Acceptance test |
| --- | --- | --- |
| Unsafe expression input | #46, F42 formula plan | Hidden edges, cycles, calls and non-finite results fail before saving. |
| Double credits | #50 and #51, F46 and F47 | Reverse a credit at its original rate. Reconcile every minor unit after splitting. |
| Untrusted pricing | #59, F55 | Reject stale catalog revisions and require approval for high discounts. |
| Marketing data ownership | #65 and #66, F61 and F62 | Require the source receipt and prevent duplicate allocation or stale signals. Verify consent with the source before live ingestion. |
| Experiment contamination | #67, F63 | Keep a normalized account in one arm and reject invalid cumulative samples. |
| Concurrent graph edits | #68, F64 | Run two saves at one version and attempt a direct database cycle. Keep masked amounts out of saved inputs. |
| Partner claims | #70, F66 | Race two independent idempotency keys on the same normalized hostname. A different member cannot read the winner. |
| Merge and undo | #72, F68 | Verify the index under the restricted role, compare record sources, race two undo requests, then reload and verify the original links. |

### Deploy and reverse the 2.72 changes

Run the registered instance commands before turning on writes. The original installer creates the state tables and pg_trgm. The next three commands install the hierarchy trigger, the partner exclusion constraint with btree_gist, and the tenant and candidate name GiST index. Check extension availability on the target database, rehearse timings and locks on a restored copy and back up before applying the commands. Resolve pre-existing overlapping claims before installing the constraint. A duplicate or invalid interval must abort the upgrade. The runtime role needs tenant grants and cannot be a superuser or bypass RLS.

For F68 import at least two records with unique IDs, names and ISO update timestamps. Supply any links as `relationships`, each with a unique `relationshipId` and an input `recordId`. Inspect `activeRecords`, `activeRelationships` and field sources before consuming the result. Undo in the console or POST the current `expectedVersion` to the record's `/unmerge` path. An overlapping edit returns 409. Reload before retrying. Undo affects the saved batch and its imported links. Do not apply irreversible mutations to upstream CRM records based on this preview.

The authenticated `GET /api/v2/r26/f68/fuzzy-dedupe-merge/candidates?name=Acme` lookup ranks the nearest 100 workspace batches, then returns at most 25 candidate rows. The index test uses temporary data in a disposable database. Test recall, false positives and end-to-end p95 on representative customer inputs before rollout.

Pause writers before rollback. Revert dependent code first. For a failed F68 rollout, run the index command's down path with migration privileges. It removes the expression index before the function. Retain the shared extensions, state, receipts and history. Only reverse the partner or hierarchy controls if the corresponding feature has been disabled. Rehearse recovery and re-run the tenant isolation checks before re-enabling traffic.

### Publish the next existing PR

The reference verification workflow installs Chromium before the PG16 runner and sets `R26_LIVE_BROWSER=1`. Keep the installed feature list in the HTTP runner in sync with the registered providers. The browser uses a fixture session on a real Nest server and a disposable database. A staging login, upstream provider verification and representative load tests remain independent release checks.

Preserve both parent histories. Verify the PR head, latest main, merge preview and test evidence refer to the intended file tree. Confirm all applicable workflows on the final head and inspect conditional skips. Land the reviewed change with a merge commit and read back its parents and tree. Recompute the preview for the next PR. Keep the original foundation branch while any sibling targets it.
