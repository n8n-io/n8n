#!/usr/bin/env bash
# Both Docker actions run on Linux. Cache actions pass the start time across steps.
report_phase() {
	local phase=$1 start=$2 result=$3 variant=$BUILD_VARIANT
	case "$variant" in
		standard|pc|coverage) ;;
		*) variant=unknown ;;
	esac
	printf -- '- Docker %s %s: %d ms (%s)\n' "$variant" "$phase" "$(( $(date +%s%3N) - start ))" "$result" \
		>> "$GITHUB_STEP_SUMMARY" || echo '::warning::Could not write Docker timing'
}

time_phase() (
	set -e
	local phase=$1 start result=failure
	shift
	start=$(date +%s%3N)
	trap 'report_phase "$phase" "$start" "$result"' EXIT
	"$@"
	result=success
)

import_archives() {
	local file
	for file in "$@"; do docker load -i "$file"; done
}

load_images() {
	local dir=$1 mode=$2 image=n8n file
	if [[ $BUILD_VARIANT == pc ]]; then image=n8n-pc; fi
	local files=("$dir/$image.tar" "$dir/runners.tar")
	for file in "${files[@]}"; do
		if [[ ! -s $file ]]; then
			echo "::error::Missing or empty image archive: $file" >&2
			return 1
		fi
	done
	if [[ $mode == prepare ]]; then
		# Coverage runs migrations on each stack. Other builds only need n8n for templates.
		if [[ $BUILD_VARIANT == coverage ]]; then return 0; fi
		files=("$dir/$image.tar")
	fi
	time_phase archive-load import_archives "${files[@]}"
}
