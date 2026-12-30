#!/usr/bin/env bash
set -euo pipefail

if [[ $1 == coverage ]]; then
  exec pnpm build:docker:coverage
fi
if [[ $DOCKER_BUILD_TARGET == runners ]]; then
  exec pnpm build:docker
fi

if [[ $1 == pc ]]; then
  DOCKER_BUILD_PC=true pnpm build:docker
  mv "$DOCKER_BUILD_TARBALL_DIR/n8n-pc.tar" "$DOCKER_BUILD_TARBALL_DIR/n8n.tar"
  docker load -i "$DOCKER_BUILD_TARBALL_DIR/n8n.tar"
  docker run --rm --entrypoint node n8nio/n8n:local -e \
    'if (!process.config.variables.v8_enable_pointer_compression) throw Error("Pointer compression is off")'
  for check in kafka edit-image; do
    docker run --rm --entrypoint node \
      -v "$PWD/.github/scripts/docker/$check-native-smoke-check.mjs:/check.mjs:ro" n8nio/n8n:local /check.mjs
  done
  export N8N_STACK_TEMPLATE_DIR="$DOCKER_BUILD_TARBALL_DIR/stack-templates"
  exec pnpm --filter n8n-containers stack:prepare
fi

node scripts/build-n8n.mjs

# Run migrations during export. Publish only if both succeed.
N8N_STACK_TEMPLATE_DIR="$DOCKER_BUILD_TARBALL_DIR/templates" \
  pnpm --filter n8n-containers stack:prepare --from-workspace &
templates=$!
result=0
node scripts/dockerize-n8n.mjs || result=$?
wait "$templates"
exit "$result"
