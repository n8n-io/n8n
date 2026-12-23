#!/usr/bin/env bash
# Run from the repository root. Only the compiler image needs network access.
set -euo pipefail

poc=docker/bazel-poc
bake=(docker buildx bake -f docker/docker-bake.hcl n8n)
# Reuse the pinned builder and the toolchain from the production Dockerfile.
awk '
  /^FROM toolchain AS native-builder/ { exit }
  { print }
' docker/images/n8n/Dockerfile > "$poc/tools.Dockerfile"
echo 'RUN apk add --no-cache librdkafka-dev' >> "$poc/tools.Dockerfile"
image=local/n8n-native-compiler:poc
"${bake[@]}" --set "n8n.dockerfile=$poc/tools.Dockerfile" --set "n8n.tags=$image" --load

# Docker image IDs include build timestamps. Use the pin, recipe and exact
# installed packages instead, so a fresh runner can reproduce the key.
{
  "${bake[@]}" --print | jq -er '.target.n8n.args.BUILDER_IMAGE | select(contains("@sha256:"))'
  cat "$poc/tools.Dockerfile"
  docker run --rm --network none "$image" sh -ec 'apk --print-arch; apk list --installed | sort'
} > "$poc/toolchain.txt"
python3 "$poc/sources.py"
