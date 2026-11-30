#!/usr/bin/env bash
set -euo pipefail

# Reproducible Before/After runner for the 5-Track Principal Engineer Architectural Showcase.
#
# Usage:
#   ./scripts/run-pe-5track-showcase.sh                 # Run integrated GREEN verification + invariants
#   ./scripts/run-pe-5track-showcase.sh --before-after  # Run Baseline RED on pe/5track-showcase-tests-only,
#                                                       # then Integrated GREEN on pe/5track-integration-showcase

MODE="${1:---integrated}"
ROOT_DIR="$(git rev-parse --show-toplevel)"
cd "$ROOT_DIR"

SHOWCASE_CMD=(pnpm --filter n8n exec vitest run src/__tests__/pe-5track-showcase/)
BUILD_PKGS=(
	--filter n8n-workflow
	--filter @n8n/engine
	--filter @n8n/hooks-api
	--filter @n8n/config
	--filter @n8n/backend-services
	--filter @n8n/agents
)

check_invariants() {
	echo ""
	echo "=== Checking Architectural Invariants ==="
	local v1_diff_lines
	v1_diff_lines="$(git diff c2a0add9aa012924e151595afc0aa545febe4e1d -- packages/@n8n/hooks-api/api/v1.d.ts | wc -l | tr -d ' ')"
	if [[ "$v1_diff_lines" != "0" ]]; then
		echo "FAIL: packages/@n8n/hooks-api/api/v1.d.ts was mutated ($v1_diff_lines diff lines)"
		exit 1
	fi
	echo "PASS: packages/@n8n/hooks-api/api/v1.d.ts has 0 mutations"

	node packages/@n8n/hooks-api/scripts/check-api.mjs

	local new_di_imports
	new_di_imports="$(git diff c2a0add9aa012924e151595afc0aa545febe4e1d -- packages/@n8n/engine/src | grep -E '^\+.*from .@n8n/di.' || true)"
	if [[ -n "$new_di_imports" ]]; then
		echo "FAIL: New @n8n/di import detected in packages/@n8n/engine/src:"
		echo "$new_di_imports"
		exit 1
	fi
	echo "PASS: Zero new @n8n/di imports in packages/@n8n/engine/src"
}

if [[ "$MODE" == "--before-after" ]]; then
	if [[ -n "$(git status --porcelain)" ]]; then
		echo "ERROR: Working tree must be clean for --before-after mode."
		exit 1
	fi

	ORIG_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
	cleanup() {
		git checkout -q "$ORIG_BRANCH"
		pnpm "${BUILD_PKGS[@]}" build >/dev/null
	}
	trap cleanup EXIT

	echo "============================================================"
	echo "PHASE 1: BEFORE (Baseline c2a0add9a via pe/5track-showcase-tests-only)"
	echo "Expecting RED (all 5 tracks / 14 scenarios failing on real defects)"
	echo "============================================================"
	git checkout -q pe/5track-showcase-tests-only
	pnpm "${BUILD_PKGS[@]}" build >/dev/null
	if "${SHOWCASE_CMD[@]}"; then
		echo "ERROR: Expected baseline suite to fail RED, but it passed!"
		exit 1
	else
		echo ""
		echo "CONFIRMED: Baseline c2a0add9a reproduces all 5-track RED defects."
	fi

	echo ""
	echo "============================================================"
	echo "PHASE 2: AFTER (Integrated pe/5track-integration-showcase)"
	echo "Expecting GREEN (all 5 tracks / 14 scenarios passing)"
	echo "============================================================"
	git checkout -q pe/5track-integration-showcase
	pnpm "${BUILD_PKGS[@]}" build >/dev/null
	"${SHOWCASE_CMD[@]}"
	check_invariants
	trap - EXIT
	echo ""
	echo "SUCCESS: Before (RED) -> After (GREEN) 5-track showcase verified!"
else
	echo "============================================================"
	echo "Running 5-Track Integrated Showcase Verification (GREEN)"
	echo "============================================================"
	"${SHOWCASE_CMD[@]}"
	check_invariants
	echo ""
	echo "SUCCESS: All 5 tracks GREEN and all invariants verified!"
fi
