# R26 foundation deployment and recovery

Part of #1, #2 and #4. See [the stack audit](r26-stack-audit.md) and [#85](https://github.com/archivv-nptel/rj-twenty-salesforce/issues/85) for feature responsibilities.

## Scope and preflight

1. Back up the core schema, tenant data, the upgrade journal and key material separately. Test restore on a clone. This change targets the first R26 deployment on the audited Twenty 2.72 tree. An installation with a partially applied split patch or pre-existing R26 tables needs schema and receipt reconciliation on a clone first. Do not mark an upgrade as complete by hand.
2. Use PostgreSQL 16 and confirm the migration owner can create tables, indexes, policies and the `pg_trgm` extension. Provision the extension with a privileged administrator if the migration role cannot do so. The application role must have neither superuser nor BYPASSRLS privileges. Keep ownership and DDL rights with the migration role. Account for pooled connections when changing credentials.
3. Configure the usual Twenty `PG_DATABASE_URL` and `APP_SECRET`. Set separate high-entropy `R26_SIGNING_SECRET` and `R26_ENCRYPTION_KEY` values through the deployment's secret manager. Each must be at least 32 characters. A missing explicit value uses the corresponding validated app secret. Pin `R26_AUTH_ISSUER` and `R26_AUTH_AUDIENCE` across signers and verifiers. Their defaults are `rj-twenty-salesforce` and `meridian-r26-api`. Never place secret values in a client bundle, logs or issue body. Stage re-encryption before replacing encryption material and plan to reissue tokens on signing-key rotation.
4. Rehearse the standard [Twenty upgrade sequence](../../packages/twenty-server/docs/UPGRADE_COMMANDS.md) on a scrubbed copy. The registered fast instance command `InstallR26FoundationFastInstanceCommand` owns all 18 ordered steps. It creates 80 state tables, 16 checkpoint tables, 16 usage ledgers, two tenant runtime tables and a restricted key lookup table. Keep the R26 steps out of the frozen legacy migration glob. Do not also apply the batch SQL examples by hand. Validate the same path with billing enabled and disabled.
5. Grant the runtime role schema usage, SELECT on required identity columns, and SELECT on the R26 state, ledger, checkpoint, limit, receipt and grant tables. Allow INSERT on state, ledger, checkpoint, limit and receipt tables. Allow UPDATE and DELETE only where needed for state or checkpoint operations, and UPDATE on limit rows. Key provisioning runs separately. RLS-protected work uses `app.tenant_id` set locally in a transaction. A privileged runtime role fails the session guard with 503.

## Identity, state and events

- The React client uses same-origin cookies. The application resolves the authenticated workspace through Twenty's access-token service. Impersonation, application, agent and API-key sessions cannot stand in for a logged-in member. Cookie writes require `x-r26-request: 1`. Keep credentialed CORS restricted to trusted origins.
- Active member lookup requires a matching workspace, undeleted membership, an explicit non-side-effect role target and broad read permission. Evaluate narrower custom roles separately before rollout. Signed token roles are an upper bound. Confirm a downgrade takes effect without waiting for a cached token to expire.
- Issue high-entropy API key material through a trusted provisioning process. Bind the SHA-256 hex digest to an existing active `core."apiKey"` ID and its matching workspace in `core.r26_api_key_grant`. Grant only viewer, member or operator. Match the live key expiry and revocation on every lookup. The runtime cannot provision itself. Revoke the old key and delete its grant during replacement.
- Check authenticated `GET /api/v2/r26/runtime` for a 200, `Cache-Control: no-store`, role list and degradation flag. Verify 401 after revocation, 403 on a workspace mismatch and 429 on quota exhaustion. Deny writes when the caller's workspace differs from the authoritative principal.
- Invoke all shared limit and breaker methods with `await`. The per-tenant bucket has capacity 120 and refills at 20 per second. Five consecutive failures open the breaker for 30 seconds. Manual degradation is independent of automatic recovery.
- Supply the original validated DTO as `requestPayload` before generating IDs, clocks or signatures. The receipt binds tenant, feature, key, actor, status, usage and request. The module interceptor sends HTTP 201 for a fresh POST and 200 for replay of the existing record, including via an alias. Changed input or reuse after deletion returns a conflict. The state, checkpoint, receipt and ledger share one transaction. A state event is emitted after commit. The EventEmitter2 notification is process-local. Use #85 A04 for durable external delivery and consumer deduplication.
- Recheck the saved version before edits. Reload stale records on conflict and do not silently overwrite another user's changes. Keep receipts through the retry window, including deleted resources. Approve a retention policy and tenant deletion procedure before launch.

## Console and contract checks

The client and PostgreSQL probe read the same endpoint pairs from `packages/twenty-front/src/modules/r26-prod/api/r26Endpoints.json`. Keep each batch's examples in `templates/batchN.json` aligned with the corresponding creation schema. On registration the probe parses the example and checks the exact paths requiring user input. Never save live credentials in the examples. Supply a signed capability token in the JSON editor for F12, vault material for F18, a binding token for F40 and a transient OAuth token for F71. Use isolated test credentials in staging. Confirm that grants and secrets are redacted in responses and streams for the relevant feature before enabling it.

After changing user-facing text, extract and compile the source catalog with the frontend Lingui targets. The browser smoke test loads the English catalog and verifies interpolation and nested field preservation. Test any enabled locale in the full workspace as well.

## Moving a feature to the new foundation

Each original PR has its own service, controller and test. Its constructor and synchronous rate checks were written for the previous runtime. The migration tool is a one-time aid for the exact split revisions in [the audit](r26-stack-audit.md). It is intentionally limited to those sources.

1. Work in a clean integration checkout containing this foundation and the intended feature commits. Install locked dependencies. The tool does not switch branches, sync refs, create commits or push.
2. Run `node scripts/r26/migrate-stack.mjs F01` to validate original hashes without writing. Replace F01 with the feature code being migrated. When several original branches are present, list them explicitly. A changed or partially migrated pair is rejected for manual reconciliation.
3. Run `node scripts/r26/migrate-stack.mjs F01 --write` to adapt the service and tests in the child checkout without touching shared registration. This replaces synchronous per-process guards with injected, awaited PostgreSQL controls and passes the original validated request to storage. The fixture uses a restricted database role and a transaction per test. The migration also adjusts the forecast audit chain, the key lookup fixture and result narrowing, and changes mocked storage call counts to checks against persisted rows.
4. For a combined rehearsal starting with the unmodified child sources, add `--register` to that first write. It imports the chosen controllers and services into `r26-foundation.module.ts` using the same providers as the runtime. This is a shared file. Perform registration once per integration group and review identities, DTOs, external side effects and route collisions before deployment. If the migration has already been applied, register the reviewed controllers and services directly in that module. Do not run the tool on top of edited files.
5. Inspect the diff. Verify test count and behavior. Run the CI commands below, including all tenant and provider regression cases in the corresponding handoff. The tool does not supply provider credentials, fix external integrations, install durable delivery, certify latency or reconcile individual UI schemas.

For a combined checkout of the original 80 heads and this foundation, the following commands reproduce the source migration and run server tests on a disposable PostgreSQL instance. Use Bash and set the loopback admin URL first. Run these commands only in a separate integration checkout.

```bash
node scripts/r26/migrate-stack.mjs
node scripts/r26/migrate-stack.mjs --register --write $(printf 'F%02d ' {1..80})
./node_modules/.bin/oxfmt --check packages/twenty-server/src/engine/core-modules/r26-prod
./node_modules/.bin/oxlint --disable-nested-config packages/twenty-server/src/engine/core-modules/r26-prod
./node_modules/.bin/tsc --noEmit -p packages/twenty-server/tsconfig.r26-prod.json
(cd packages/twenty-server && node -r ts-node/register/transpile-only -r tsconfig-paths/register scripts/verify-r26-postgres.ts --jest src/engine/core-modules/r26-prod --json --outputFile=/tmp/r26-server.json)
node scripts/ci/verify-pr-evidence.mjs --test-report /tmp/r26-server.json
```

The CLI supervises Jest in band. It passes the temporary restricted login into Jest and removes the test administrator URL from the child environment. It drops the database even if Jest reports a failure. Run the browser console tests separately. To abandon a rehearsal, retain its logs and discard only the isolated checkout. Do not rewrite a shared branch.

## Acceptance and rollback

Run the repository checks from the root after an immutable dependency install. The PostgreSQL script accepts only a disposable loopback PostgreSQL 16 administrator URL in `R26_TEST_DATABASE_URL`. It creates a random database and restricted login, then drops both in cleanup. Keep it separate from production credentials.

```bash
yarn install --immutable
yarn nx build twenty-shared --skip-nx-cache
./node_modules/.bin/tsc --noEmit -p packages/twenty-server/tsconfig.r26-prod.json
(cd packages/twenty-server && node -r ts-node/register/transpile-only -r tsconfig-paths/register scripts/verify-r26-postgres.ts)
(cd packages/twenty-front && ../../node_modules/.bin/jest --config jest.r26-prod.config.mjs --runInBand --no-cache)
(cd packages/twenty-e2e-testing && yarn playwright install --with-deps chromium --only-shell && node scripts/verify-r26-browser.mjs)
yarn nx run-many -t test build lint typecheck -p twenty-front twenty-server --skip-nx-cache
```

The PG16 script verifies the instance command, a rollback when the key table is missing, the individual steps, performance indexes, roles, pooling, concurrent writes, replay and the Nest runtime endpoint. Its four upstream tables contain only the columns needed for the test. The Chromium test mounts the production component bundle in an isolated HTTP server and checks visible errors for absent feature handlers. Verify a signed-in real workspace, a restricted member and a second workspace separately on a staging clone. Test both routes, loading, cancellation, stale responses, create, edit, stream, delete and a failed provider on each integrated feature.

Stop the rollout if permissions, table counts, tenant isolation, rate enforcement or login checks fail. Drain writers and workers before changing the schema. Preserve a copy of any writes since the upgrade. Revert application traffic first. The instance command's down path removes the R26 tables, receipts and usage history. Use it only on an empty deployment or a disposable clone. On populated systems restore a verified backup and reconcile new writes or use a forward repair. Check row counts, ledger totals, grants and service health before reopening traffic.
