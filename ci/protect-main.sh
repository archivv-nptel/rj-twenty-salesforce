#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-archivv-nptel/rj-twenty-salesforce}"
RULES_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/main-rules.json"

echo "Applying branch protection ruleset to ${REPO} from ${RULES_FILE}..."
gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  "/repos/${REPO}/rulesets" \
  --input "${RULES_FILE}"
echo "Done."
