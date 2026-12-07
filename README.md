# RJ Twenty Salesforce

RJ Twenty Salesforce is a self-hosted CRM based on [Twenty commit `4e036d8d`](https://github.com/twentyhq/twenty/commit/4e036d8de867f18233fd5718609071f3dd1b3f81).
The full monorepo uses Yarn workspaces and Nx. The favicon service is the sole
vendored companion. Its provenance and local integration are in [vendor/MANIFEST.md](vendor/MANIFEST.md).

## Start locally

Install Docker with the Compose v2 plugin, Git, and OpenSSL. On Windows, use
Docker Desktop with its WSL 2 engine and integration enabled for your Linux
distribution. Keep the checkout in the WSL filesystem and run the commands
from the WSL shell.

```bash
git clone https://github.com/archivv-nptel/rj-twenty-salesforce.git
cd rj-twenty-salesforce
(
  umask 077
  set -o noclobber
  {
    grep -Ev '^(PG_DATABASE_PASSWORD|ENCRYPTION_KEY)=' .env.example
    printf 'PG_DATABASE_PASSWORD=%s\n' "$(openssl rand -hex 24)"
    printf 'ENCRYPTION_KEY=%s\n' "$(openssl rand -base64 32)"
  } > .env
)
docker compose -f docker-compose.local.yml config --quiet
docker compose -f docker-compose.local.yml up --build -d --wait
```

Open http://localhost:8080. The CRM API reports readiness at `/healthz`.
The source-built server and worker share an image and use the `default`
database in PostgreSQL 16 and Redis 8 with `noeviction`. The root toolchain
uses Node 26.13.1 and Yarn 4.18.1. Favicon uses Node 24.5.0 and Yarn 4.11.0.

Keep the generated `.env` for the lifetime of the database. The hex database
password is safe to embed in the connection URL. The Base64 encryption key
decodes to 32 bytes. Compose binds both HTTP ports to loopback.
`FAVICON_BASE_URL` must be reachable from the browser and defaults to
`http://localhost:3005`. Use a browser-reachable HTTPS URL when serving the
CRM over HTTPS. `FAVICON_INTERNAL_URL` defaults to `http://favicon:3005` in
Compose and `http://127.0.0.1:3005` in a host process.
The favicon health endpoint is `/health`.

```bash
docker compose -f docker-compose.local.yml ps
docker compose -f docker-compose.local.yml logs worker
docker compose -f docker-compose.local.yml down
```

## Development and support

- [Source and documentation](https://github.com/archivv-nptel/rj-twenty-salesforce/tree/main/packages/twenty-docs)
- [Issue tracker](https://github.com/archivv-nptel/rj-twenty-salesforce/issues)
- [Project discussions](https://github.com/archivv-nptel/rj-twenty-salesforce/discussions)
- [Agent and development instructions](AGENTS.md)

Telemetry defaults to off and can be enabled with `TELEMETRY_ENABLED=true`.
OAuth, SMTP, S3, Sentry, and commercial integrations require their own
configuration. Favicon cache misses can contact the requested domain,
common favicon locations on that domain, and Google's favicon fallback.
Optional integrations, bundled app catalogs, and linked upstream policies
can still reference external services.

See [LICENSE](LICENSE) and the licenses and notices in individual packages.
