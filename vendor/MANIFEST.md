# Vendored favicon service

Source is [twentyhq/favicon](https://github.com/twentyhq/favicon) at
`e625aede7f33a0bcf894742a50c3c98617508cbc` under the [MIT license](favicon/LICENSE).
Its package manifest and lockfile are upstream copies. The service has its own
Yarn installation and stays outside the monorepo workspaces and Nx project graph.

The tracked upstream local settings file was omitted. The service defaults to
local storage and listens on port 3005, with `GET /health` for readiness.
Compose uses a persistent storage volume and publishes the service on loopback.
The application uses `FAVICON_BASE_URL` for browser-visible URLs and
`FAVICON_INTERNAL_URL` for its own requests to the service.

For a host build from `vendor/favicon`, put Yarn 4.11.0 on PATH and run
`YARN_RC_FILENAME=.yarnrc-favicon.yml yarn install --immutable`, then
`YARN_RC_FILENAME=.yarnrc-favicon.yml yarn build`. The distinct configuration
filename prevents the parent monorepo's newer Yarn settings from being inherited.
