#!/usr/bin/env bash
set -euo pipefail

repository=https://github.com/archivv-nptel/rj-twenty-salesforce.git
project_dir=${1:-rj-twenty-salesforce}

for command in git docker openssl; do
  command -v "$command" >/dev/null || { echo "Missing command $command" >&2; exit 1; }
done
docker compose version >/dev/null
docker info >/dev/null

if [[ ! -e "$project_dir" ]]; then
  git clone --depth 1 "$repository" "$project_dir"
fi
cd "$project_dir"
test -f docker-compose.local.yml
test -f .env.example

if [[ ! -e .env ]]; then
  (
    umask 077
    set -o noclobber
    {
      grep -Ev '^(PG_DATABASE_PASSWORD|ENCRYPTION_KEY)=' .env.example
      printf 'PG_DATABASE_PASSWORD=%s\n' "$(openssl rand -hex 24)"
      printf 'ENCRYPTION_KEY=%s\n' "$(openssl rand -base64 32)"
    } > .env
  )
fi

docker compose -f docker-compose.local.yml up --build -d --wait
printf 'RJ Twenty Salesforce is available at http://localhost:8080\n'
