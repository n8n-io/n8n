#!/usr/bin/env bash
set -euo pipefail

node scripts/build-n8n.mjs

# Run migrations once per archive, in parallel with the Docker build. Do not
# publish either output if one fails. Both processes must finish before upload.
N8N_STACK_TEMPLATE_DIR="$DOCKER_BUILD_TARBALL_DIR/templates" \
  pnpm --filter n8n-containers stack:prepare --from-workspace &
templates=$!
result=0
node scripts/dockerize-n8n.mjs || result=$?
wait "$templates" || result=$?
exit "$result"
