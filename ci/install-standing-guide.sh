#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-archivv-nptel/rj-twenty-salesforce}"
GUIDE_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/standing-guide-issue.md"

echo "Creating standing engineering guide issue on ${REPO}..."
gh issue create \
  --repo "${REPO}" \
  --title "Standing Engineering Guide — 4-Layer 100% Production & Verification Gate" \
  --body-file "${GUIDE_FILE}"
echo "Done."
