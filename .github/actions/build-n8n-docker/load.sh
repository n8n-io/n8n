#!/usr/bin/env bash
set -euo pipefail

image=/tmp/n8n-images/$TARGET
docker load -i "$image/$TARGET.tar"

# Standard templates are built before Docker assigns the local image ID.
if [[ -d "$image/templates" ]]; then
  id=$(docker image inspect --format '{{.Id}}' n8nio/n8n:local)
  mkdir -p "$image/stack-templates"
  ln -sfn ../templates "$image/stack-templates/${id#sha256:}"
fi
if [[ -d "$image/stack-templates" ]]; then
  echo "N8N_STACK_TEMPLATE_DIR=$image/stack-templates" >> "$GITHUB_ENV"
fi
