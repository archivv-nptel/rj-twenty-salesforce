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
