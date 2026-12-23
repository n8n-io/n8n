#!/usr/bin/env bash
# Run from the repository root after pnpm build:n8n.
set -euo pipefail

poc=docker/bazel-poc
test -f compiled/bin/n8n

# Split the real Dockerfile at the CLI copy. Keep the native builds, pins,
# symlinks and COPY exclusions in one place. Never edit the release Dockerfile.
awk '
  /^FROM [$]{RUNTIME_IMAGE}$/ { print $0 " AS runtime"; runtime++; next }
  /^COPY --exclude=node_modules --exclude=kafka-deps / { print "FROM scratch AS cli"; cli++ }
  { print }
  /^COPY docker\/images\/n8n\/docker-entrypoint.sh / { entry++; exit }
  END { if (runtime != 1 || cli != 1 || entry != 1) exit 1 }
' docker/images/n8n/Dockerfile > "$poc/inputs.Dockerfile"

for layer in runtime cli; do
  docker buildx bake -f docker/docker-bake.hcl n8n \
    --set "n8n.dockerfile=$poc/inputs.Dockerfile" \
    --set "n8n.target=$layer" \
    --set "n8n.output=type=tar,dest=$poc/$layer.tar" \
    --set n8n.args.SOURCE_DATE_EPOCH=0
done
