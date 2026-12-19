#!/usr/bin/env bash
set -euo pipefail

[[ $(uname -m) == aarch64 && $(nproc) == "$CPUS" ]]
docker buildx inspect --bootstrap
docker buildx du

# Capture cumulative counters per device. Do not count partitions twice.
snapshot() {
  echo "sample $1 $(date +%s%3N)"
  head -1 /proc/stat
  grep -E 'MemAvailable|SwapFree' /proc/meminfo
  awk '$3 ~ /^(vd[a-z]+|sd[a-z]+|nvme[0-9]+n[0-9]+|xvd[a-z]+)$/ {print "disk",$3,$4,$6,$8,$10,$13}' /proc/diskstats
  awk '/:/ && $1 != "lo:" {print "net",$1,$2,$10}' /proc/net/dev
  grep -H '^some' /proc/pressure/{cpu,io,memory} || true
}

targets=$(docker buildx bake -f docker/docker-bake.hcl release --print | jq -ce '.group.release.targets')
for phase in restored warm; do
  dest="$RUNNER_TEMP/$phase"
  log="$RUNNER_TEMP/$phase.log"
  snapshot "$phase"
  (while sleep 5; do snapshot "$phase"; done) &
  monitor=$!
  trap 'kill "$monitor" 2>/dev/null || true' EXIT
  start=$(date +%s%3N)
  node .github/scripts/docker/rehearse.mjs export "$dest" 2>&1 | tee "$log"
  elapsed=$(( $(date +%s%3N) - start ))
  kill "$monitor" || true
  trap - EXIT
  snapshot "$phase"
  jq -e --argjson targets "$targets" '. as $meta | ($targets | length == 6) and all($targets[]; ($meta[.]["containerimage.digest"] // "") | test("^sha256:[0-9a-f]{64}$"))' "$dest/metadata.json"
  hits=$(grep -cE '^#[0-9]+ CACHED' "$log" || true)
  echo "ARM $CPUS vCPU $phase: $elapsed ms, $hits cached steps" | tee -a "$GITHUB_STEP_SUMMARY"
done
