#!/usr/bin/env bash
# Run from the repository root after pnpm build:n8n on a Linux CI runner.
set -euo pipefail

mode=$1
poc=docker/bazel-poc
file=docker/images/n8n/Dockerfile
recipe=$poc/inputs.Dockerfile
bake=(docker buildx bake -f docker/docker-bake.hcl --progress=plain --provenance=false)
archive=$RUNNER_TEMP/bindings.tar
layout=$RUNNER_TEMP/layout
images=/tmp/n8n-images

# The builder digest pins Node (including the ABI) and the Alpine base.
# The manifest digest selects the exact binaries, not a mutable version tag.
key() {
  python3 "$poc/sources.py"
  {
    "${bake[@]}" n8n --print | jq -ceS '.target.n8n | {platforms, args: (.args |
      {BUILDER_IMAGE, RUNTIME_IMAGE, ENABLE_POINTER_COMPRESSION})}'
    sha256sum "$file" "$poc"/{ivm,sqlite,kafka}.tar
  } | sha256sum | cut -d' ' -f1
}

case "$mode" in
  seed)
    # Export only the three binaries, from the actual production compiler stage.
    awk '
      /^FROM node-source AS npm-runtime/ {
        # Without the runtime COPY, BuildKit omits the targets of pnpm symlinks.
        print "RUN --mount=type=bind,source=compiled/node_modules,target=/store test -d /store/.pnpm"
        print "FROM scratch AS bindings"; stop=1
      }
      !stop { print }
      /^COPY --from=native-builder / { print "COPY --from=native-builder " $3 " /"; copies++ }
      END { if (!stop || copies != 3) exit 1 }
    ' "$file" > "$recipe"
    key > "$RUNNER_TEMP/key"
    "${bake[@]}" n8n --set "n8n.dockerfile=$recipe" --set n8n.target=bindings \
      --set "n8n.output=type=oci,dest=$archive"
    manifest=$(tar -xOf "$archive" index.json | jq -er '.manifests | select(length == 1) | .[0].digest')
    echo "digest=$manifest" | tee -a "$GITHUB_OUTPUT"
    echo "key=$(cat "$RUNNER_TEMP/key")" >> "$GITHUB_OUTPUT"
    exit 0
    ;;
  oci)
    key > "$RUNNER_TEMP/key"
    if [[ $(cat "$RUNNER_TEMP/key") != "$EXPECTED_KEY" ]]; then
      echo 'Native inputs differ from the producer.' >&2
      exit 1
    fi
    mkdir "$layout"
    tar xf "$archive" -C "$layout"
    [[ $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]]
    echo "${DIGEST#sha256:}  $layout/blobs/sha256/${DIGEST#sha256:}" | sha256sum -c -
    awk '
      /^COPY --from=native-builder / {
        sub(/^COPY --from=native-builder [^ ]+\//, "COPY --from=bindings /"); copies++
      }
      { print }
      END { if (copies != 3) exit 1 }
    ' "$file" > "$recipe"
    bake+=(--set "n8n.dockerfile=$recipe" --set "n8n.contexts.bindings=oci-layout://$layout@$DIGEST")
    ;;
  full|kafka)
    # Change only the RUN cache keys, not compiler flags. The shared builder
    # can still return cached RUN steps with Bake's no-cache-filter.
    awk -v mode="$mode" '
      /^RUN (BUILD_LIBRDKAFKA=0 )?node "\$NODE_GYP" rebuild/ && (mode == "full" || /BUILD_LIBRDKAFKA/) {
        sub(/^RUN /, "RUN : " mode "; "); changed++
      }
      { print }
      END { if (changed != (mode == "full" ? 3 : 1)) exit 1 }
    ' "$file" > "$recipe"
    bake+=(--set "n8n.dockerfile=$recipe")
    ;;
  normal) ;;
  *) exit 2 ;;
esac

# Same targets and archive settings as scripts/dockerize-n8n.mjs.
mkdir -p "$images"
for target in n8n runners; do
  bake+=(--set "$target.output=type=docker,dest=$images/$target.tar,compression=zstd,compression-level=3")
done
"${bake[@]}" n8n runners 2>&1 | tee "$RUNNER_TEMP/bake.log"
if [[ $mode == oci ]]; then
  grep -F 'COPY --from=bindings' "$RUNNER_TEMP/bake.log"
  if grep -F 'native-builder ' "$RUNNER_TEMP/bake.log"; then exit 1; fi
fi
# The build can succeed despite a cache hit. Reject mislabeled trials.
case "$mode" in
  full) expected=3 ;;
  kafka) expected=1 ;;
  normal|oci) expected=0 ;;
esac
actual=$(grep -cE 'COPY Release/(confluent-kafka-javascript|node_sqlite3|isolated_vm)\.node' "$RUNNER_TEMP/bake.log" || true)
if [[ $mode == kafka ]]; then grep -F 'COPY Release/confluent-kafka-javascript.node' "$RUNNER_TEMP/bake.log"; fi
if [[ $actual != "$expected" ]]; then
  echo "Expected $expected native compilations for $mode, got $actual." >&2
  exit 1
fi
