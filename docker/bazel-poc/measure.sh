#!/usr/bin/env bash
# Run from the repository root on a fresh Blacksmith runner.
set -euo pipefail

cd docker/bazel-poc
bazel=(pnpm dlx @bazel/bazelisk@1.28.1)
log="$RUNNER_TEMP/bazel-actions.json"
events=$(mktemp)
trap 'rm -f "$events"' EXIT
sha256sum runtime.tar cli.tar

time "${bazel[@]}" build //:n8n //:load --output_groups=+digest,+root_blob \
  --execution_log_json_file="$log" --build_event_json_file="$events" --noremote_cache_async

# Do not print the endpoint or headers. They can contain credentials.
jq -c '
  select(.structuredCommandLine.commandLineLabel == "canonical") |
  [.structuredCommandLine.sections[]?.optionList.option[]? | {key: .optionName, value: .optionValue}] | from_entries |
  {endpoint: ((.remote_cache // "") != ""),
   reads: ((.remote_accept_cached // "1") | IN("1", "true")),
   uploads: ((.remote_upload_local_results // "1") | IN("1", "true"))}
' "$events"
jq -c 'select(.mnemonic == "LayerCompress" or .mnemonic == "ImageManifest") |
  {targetLabel, runner, cacheable, remoteCacheable, action: .digest.hash}' "$log"

digest=$(cat bazel-bin/n8n_digest)
echo "digest=$digest" >> "$GITHUB_OUTPUT"
{
  echo "### $GITHUB_JOB: \`$digest\`"
  echo '| Action | Target | Result |'
  echo '| --- | --- | --- |'
  jq -r 'select(.mnemonic == "LayerCompress" or .mnemonic == "ImageManifest") |
    "| \(.mnemonic) | \(.targetLabel) | \(.runner) |"' "$log"
} >> "$GITHUB_STEP_SUMMARY"
jq -r '.layers[] | [.digest, .size] | @tsv' bazel-bin/n8n_manifest.json

time "${bazel[@]}" run //:load
image=docker.io/local/n8n:rules-img-poc
test "$(docker run --rm --pull=never --network none "$image" --version)" = "$EXPECTED_VERSION"
docker run --rm --pull=never --network none -i --entrypoint node "$image" --input-type=module \
  < ../../.github/scripts/docker/native-addons-smoke-check.mjs
docker run --rm --pull=never --network none --entrypoint sh "$image" -ec '
  cd /usr/local/lib/node_modules/n8n/node_modules/.pnpm/@confluentinc+kafka-javascript@*/node_modules/@confluentinc/kafka-javascript
  node -e "require(\"./librdkafka.js\"); console.log(\"Kafka native addon loaded.\")"
'
