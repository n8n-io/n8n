#!/usr/bin/env bash
# Run from the repository root after tools.sh, once per fresh runner.
set -euo pipefail

cd docker/bazel-poc
log="$RUNNER_TEMP/native.json"
sha256sum toolchain.txt ivm.tar sqlite.tar kafka.tar
# On this branch use only a job-local disk cache. Leave Blacksmith's write policy intact.
time pnpm dlx @bazel/bazelisk@1.28.1 build //:native \
  --remote_cache= --disk_cache="$RUNNER_TEMP/native-cache" \
  --execution_log_json_file="$log" --action_env=PATH=/usr/local/bin:/usr/bin:/bin

jq -c '{targetLabel, runner, cacheHit, action: .digest.hash, time: .metrics.totalTime}' "$log"
jq -se --arg phase "$GITHUB_JOB" '
  (map(.targetLabel) | sort) == ["//:ivm", "//:kafka", "//:sqlite"] and
  (if $phase == "seed" then all(.cacheHit == false and .runner == "local")
   else all(.cacheHit and .runner == "disk cache hit") end)
' "$log"
sha256sum bazel-bin/*.node | tee "$RUNNER_TEMP/binaries.sha256"
digest=$(sha256sum "$RUNNER_TEMP/binaries.sha256" | cut -d' ' -f1)
if [[ "$GITHUB_JOB" == replay ]]; then
  test "$digest" = "$EXPECTED_NATIVE_DIGEST"
fi
echo "digest=$digest" >> "$GITHUB_OUTPUT"
