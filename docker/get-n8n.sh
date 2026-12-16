#!/bin/sh
#
# get-n8n.sh — one-script setup for a self-hosted n8n instance (docker compose).
#
# Usage:
#   curl -fsSL https://get.n8n.io | sh
#   curl -fsSL https://get.n8n.io | sh -s -- --upgrade
#
# Prefer to inspect before running?
#   curl -fsSL https://get.n8n.io -o get-n8n.sh && less get-n8n.sh && sh get-n8n.sh
#
# Source: https://github.com/n8n-io/n8n/blob/master/docker/get-n8n.sh
set -eu

SCRIPT_VERSION="1.5.0"
# The version to install is derived from the latest stable GitHub release in
# resolve_n8n_version(); this fallback only applies when that lookup fails.
FALLBACK_N8N_VERSION="2.43.4"
# Sandbox service release (API, runner and sandbox images ship together).
# Pinned here, not resolved at run time: the stack definition must match it.
# --upgrade moves existing installs to this pin.
SANDBOX_VERSION="1.18.1"
N8N_DIR="${N8N_DIR:-./n8n}"
N8N_PORT=5678
SOURCE_URL="https://github.com/n8n-io/n8n/blob/master/docker/get-n8n.sh"
# The stack definition lives next to this script in the repo and is downloaded
# at install time. A plain filesystem path also works (used by the test
# harness to install from a working copy).
COMPOSE_SOURCE="${N8N_COMPOSE_URL:-https://raw.githubusercontent.com/n8n-io/n8n/master/docker/get-n8n-compose.yml}"
COMPOSE_HISTORY_URL="https://github.com/n8n-io/n8n/commits/master/docker/get-n8n-compose.yml"
DOCS_HOSTING_URL="https://docs.n8n.io/hosting/"
DOCS_EVERYDAY_URL="https://docs.n8n.io/deploy/host-n8n/install-options/one-line-setup#everyday-commands"

UPGRADE=0
NO_START=0
REQUESTED_VERSION=""

# Anonymous failure report (RudderStack): offered only when an install or
# upgrade fails, and sent only after the user answers yes. The payload is the
# script version, OS name, install|upgrade mode and the failed step — nothing
# else. The write key is a public client-side key. DO_NOT_TRACK=1 disables
# the offer entirely.
TELEMETRY_URL="https://nnrry.dataplane.rudderstack.com/v1/track"
TELEMETRY_WRITE_KEY="3IDNZwfcE0lfjVDb0Y1wp8ZVGlg"
# Set before steps whose failure could be on n8n's side (stack definition
# download, image pulls, container start, health check). Failures of the
# user's environment (no docker, port taken, ...) leave it empty and no
# report is offered.
STEP=""

# Apply ANSI styling only when stdout is a terminal that supports it and the
# user hasn't opted out (https://no-color.org).
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
	BOLD=$(printf '\033[1m')
	DIM=$(printf '\033[2m')
	CYAN=$(printf '\033[36m')
	GREEN=$(printf '\033[32m')
	YELLOW=$(printf '\033[33m')
	RESET=$(printf '\033[0m')
else
	BOLD='' DIM='' CYAN='' GREEN='' YELLOW='' RESET=''
fi
# stderr can be a terminal when stdout isn't, so red gets its own check and reset.
if [ -t 2 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
	RED=$(printf '\033[1;31m')
	RED_RESET=$(printf '\033[0m')
else
	RED='' RED_RESET=''
fi

say() { printf '%s\n' "$*"; }
ok() { printf '%s\342\234\224%s %s\n' "$GREEN" "$RESET" "$*"; }

# Never sends without an explicit yes. The prompt uses /dev/tty because
# 'curl | sh' owns stdin; without a terminal there is no prompt and no report.
offer_failure_report() {
	[ -n "$STEP" ] || return 0
	[ -z "${DO_NOT_TRACK:-}" ] || return 0
	printf '\nSend an anonymous failure report to n8n, so we can fix this?\n(script version, OS name, failed step — nothing else) [y/N] ' >/dev/tty 2>/dev/null || return 0
	read -r answer </dev/tty 2>/dev/null || return 0
	case "$answer" in
	[Yy]*) ;;
	*) return 0 ;;
	esac
	mode="install"
	[ "$UPGRADE" -eq 1 ] && mode="upgrade"
	body="{\"anonymousId\":\"$(gen_secret)\",\"event\":\"install_failed\",\"properties\":{\"scriptVersion\":\"${SCRIPT_VERSION}\",\"os\":\"$(uname -s)\",\"mode\":\"${mode}\",\"step\":\"${STEP}\"}}"
	if command -v curl >/dev/null 2>&1; then
		curl -s -o /dev/null --max-time 5 -u "${TELEMETRY_WRITE_KEY}:" \
			-H 'Content-Type: application/json' -d "$body" "$TELEMETRY_URL" 2>/dev/null || true
	elif command -v wget >/dev/null 2>&1; then
		wget -q -O /dev/null -T 5 \
			--header="Authorization: Basic $(printf '%s:' "$TELEMETRY_WRITE_KEY" | base64)" \
			--header='Content-Type: application/json' \
			--post-data="$body" "$TELEMETRY_URL" 2>/dev/null || true
	fi
	printf 'Thank you!\n' >/dev/tty 2>/dev/null || true
}

fail() {
	printf '%sError:%s %s\n' "$RED" "$RED_RESET" "$*" >&2
	offer_failure_report
	exit 1
}

usage() {
	cat <<EOF
get-n8n.sh v${SCRIPT_VERSION} — set up a self-hosted n8n instance with docker compose.

Usage: get-n8n.sh [options]
       curl -fsSL https://get.n8n.io | sh -s -- [options]

Options:
  --version [x.y.z]  Without a value: print script version and the n8n version
                     that would be installed (latest stable). With a value:
                     install (or, with --upgrade, upgrade to) that n8n version.
  --upgrade          Upgrade an existing install: updates the N8N_VERSION and
                     N8N_SANDBOX_VERSION lines in .env, points the sandbox image
                     tags in compose.yml at N8N_SANDBOX_VERSION, adds the
                     sandbox volume store to compose.yml and the settings that
                     are missing to .env, pulls images and restarts. Never
                     changes any other value or secret.
  --no-start         Write the configuration files but don't start n8n.
  --help             Show this help.

Environment:
  N8N_DIR            Install directory (default: ./n8n)
  DO_NOT_TRACK=1     Never offer to send an anonymous failure report.

For production-grade setups (TLS, Postgres, queue mode) see:
  ${DOCS_HOSTING_URL}
EOF
}

parse_args() {
	while [ $# -gt 0 ]; do
		case "$1" in
			--version)
				if [ $# -gt 1 ] && [ "${2#-}" = "$2" ]; then
					valid_n8n_version "$2" ||
						fail "invalid --version '$2' — expected a release version like 2.32.0"
					REQUESTED_VERSION="$2"
					shift
				else
					say "get-n8n.sh v${SCRIPT_VERSION} (installs the latest stable n8n, currently $(resolve_n8n_version), with sandbox service ${SANDBOX_VERSION})"
					exit 0
				fi
				;;
			--upgrade) UPGRADE=1 ;;
			--no-start) NO_START=1 ;;
			--help | -h)
				usage
				exit 0
				;;
			*)
				usage >&2
				fail "unknown option: $1"
				;;
		esac
		shift
	done
}

check_deps() {
	command -v docker >/dev/null 2>&1 || fail "Docker is not installed.
  Install it first:
    Linux / WSL:   curl -fsSL https://get.docker.com | sh
                   then: sudo usermod -aG docker \$USER && re-open your shell
    macOS:         https://docs.docker.com/desktop/setup/install/mac-install/
    Windows:       https://docs.docker.com/desktop/setup/install/windows-install/
                   (enable your distro under Settings > Resources > WSL integration)
  Podman, Colima and other Docker-compatible engines work too: install the
  'docker' CLI with the compose plugin and point DOCKER_HOST at their socket."

	docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 plugin is not available.
  ('docker compose version' failed — the legacy 'docker-compose' binary is not supported.)
  See https://docs.docker.com/compose/install/"

	docker info >/dev/null 2>&1 || fail "The Docker daemon is not running (or DOCKER_HOST points at a dead socket).
  Start Docker (e.g. open Docker Desktop, or 'sudo systemctl start docker') and re-run.
  Podman/Colima users: make sure the machine/socket is running, e.g.
  'podman machine start' or 'colima start', and DOCKER_HOST points at it."

	ok "Docker found ($(docker --version | awk '{print $3}' | tr -d ','))"
	ok "Docker Compose found ($(docker compose version --short 2>/dev/null))"
}

# Prints the content of a URL (or plain file path) to stdout.
fetch() {
	case "$1" in
	*://*)
		if command -v curl >/dev/null 2>&1; then
			curl -fsSL --max-time 10 "$1" 2>/dev/null
		elif command -v wget >/dev/null 2>&1; then
			wget -qO- -T 10 "$1" 2>/dev/null
		else
			return 2
		fi
		;;
	*) cat "$1" 2>/dev/null ;;
	esac
}

# Returns 0 if an HTTP GET against $1 gets any response at all.
http_get() {
	if command -v curl >/dev/null 2>&1; then
		curl -sf -o /dev/null --max-time 3 "$1"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -O /dev/null -T 3 "$1" 2>/dev/null
	else
		return 2
	fi
}

port_in_use() {
	# In use only when something actually answers. Refusals AND timeouts count
	# as free: Windows firewalls/WSL drop instead of refusing, which made the
	# old "anything but refused" check a false positive. --noproxy keeps a
	# corporate proxy from answering on 127.0.0.1's behalf. Ambiguous cases
	# fall through to the container healthcheck, which surfaces real conflicts.
	if command -v curl >/dev/null 2>&1; then
		rc=0
		curl -s -o /dev/null --noproxy '*' --max-time 2 "http://127.0.0.1:${N8N_PORT}/" 2>/dev/null || rc=$?
		# rc 0 = HTTP response; 52/56 = connection accepted but no/broken reply.
		[ "$rc" -eq 0 ] || [ "$rc" -eq 52 ] || [ "$rc" -eq 56 ]
	elif command -v wget >/dev/null 2>&1; then
		rc=0
		wget -q -O /dev/null --no-proxy -T 2 "http://127.0.0.1:${N8N_PORT}/" 2>/dev/null || rc=$?
		# rc 0 = OK response; 8 = server issued an error response.
		[ "$rc" -eq 0 ] || [ "$rc" -eq 8 ]
	else
		return 1
	fi
}

gen_secret() {
	if command -v openssl >/dev/null 2>&1; then
		openssl rand -hex 24
	else
		od -An -tx1 -N24 /dev/urandom | tr -d ' \n'
	fi
}

# 32 random bytes in standard base64, the form of the sandbox service's volume
# store signing key.
gen_signing_key() {
	if command -v openssl >/dev/null 2>&1; then
		openssl rand -base64 32
	else
		head -c 32 /dev/urandom | base64
	fi
}

# Exactly three dot-separated numeric components (e.g. 2.32.0).
valid_n8n_version() {
	case "$1" in
	*[!0-9.]* | *.*.*.* | .* | *. | *..*) return 1 ;;
	[0-9]*.[0-9]*.[0-9]*) return 0 ;;
	*) return 1 ;;
	esac
}

# Latest stable n8n version from GitHub releases; FALLBACK_N8N_VERSION covers
# offline/API failures. Installs stay pinned in .env — never a floating tag,
# which would silently upgrade (and run DB migrations) on any container recreate.
resolve_n8n_version() {
	releases_url="https://api.github.com/repos/n8n-io/n8n/releases/latest"
	v="$(fetch "$releases_url" | sed -n 's/.*"tag_name": *"n8n@\([0-9][0-9.]*\)".*/\1/p' | head -n1)"
	if valid_n8n_version "$v"; then
		printf '%s\n' "$v"
	else
		printf '%s\n' "$FALLBACK_N8N_VERSION"
	fi
}

write_env() {
	sandbox_api_key="$(gen_secret)"
	runner_key="$(gen_secret)"
	registration_token="$(gen_secret)"
	cat >"${N8N_DIR}/.env" <<EOF
# Generated by get-n8n.sh v${SCRIPT_VERSION}. Keep this file out of version control.

# Versions to run. 'get-n8n.sh --upgrade' updates these two lines, adds missing
# settings, and changes no other value. The sandbox service API, runner and
# sandbox images share one release.
N8N_VERSION=${INSTALL_VERSION}
N8N_SANDBOX_VERSION=${SANDBOX_VERSION}

# Code-node user code (JavaScript and Python) runs in the separate 'runners'
# container. The broker binds 0.0.0.0 so that container can reach it — its
# port (5679) stays private to the compose network.
N8N_RUNNERS_MODE=external
N8N_RUNNERS_BROKER_LISTEN_ADDRESS=0.0.0.0
N8N_RUNNERS_AUTH_TOKEN=$(gen_secret)

# Web search for the AI assistant runs through the bundled SearXNG service.
# Optionally set a Brave Search API key instead — it takes priority.
INSTANCE_AI_BRAVE_SEARCH_API_KEY=
N8N_INSTANCE_AI_SEARXNG_URL=http://searxng:8080
SEARXNG_SECRET=$(gen_secret)

N8N_INSTANCE_AI_SANDBOX_ENABLED=true
N8N_INSTANCE_AI_SANDBOX_PROVIDER=n8n-sandbox
N8N_INSTANCE_AI_SANDBOX_API_URL=http://sandbox-api:8080
N8N_SANDBOX_SERVICE_URL=http://sandbox-api:8080
# Sandboxes mount the Assistant's dependencies from a volume that n8n publishes.
N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_ENABLED=true
N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING=true

# Sandbox service secrets — generated uniquely for this install.
# The API and runner sides must agree, so each secret appears twice.
#
# Must match a value in SANDBOX_API_KEYS above — this is how n8n authenticates
# to the sandbox.
SANDBOX_API_KEYS=${sandbox_api_key}
N8N_SANDBOX_SERVICE_API_KEY=${sandbox_api_key}

SANDBOX_API_RUNNER_REGISTRATION_TOKEN=${registration_token}
SANDBOX_RUNNER_REGISTRATION_TOKEN=${registration_token}

SANDBOX_API_RUNNER_API_KEY=${runner_key}
SANDBOX_RUNNER_API_KEYS=${runner_key}

# Signs the links runners download shared volumes from. A fixed key keeps the
# links valid when the API restarts.
SANDBOX_API_VOLUME_LOCAL_SIGNING_KEY=$(gen_signing_key)
EOF
	chmod 600 "${N8N_DIR}/.env"
}

# The stack definition is maintained in the repo (COMPOSE_SOURCE) and
# versioned via its '# compose-version: N' line. It is downloaded once at
# install time; after that the local copy belongs to the user, except for the
# sandbox image tags that --upgrade repoints (migrate_compose_sandbox_pins)
# and the volume store it adds (migrate_compose_volume_store).
compose_version() { sed -n 's/^# compose-version: *//p' | head -n1; }

write_compose() {
	if ! fetch "$COMPOSE_SOURCE" >"${N8N_DIR}/compose.yml.tmp" ||
		! grep -q '^services:' "${N8N_DIR}/compose.yml.tmp"; then
		rm -f "${N8N_DIR}/compose.yml.tmp"
		fail "could not download the stack definition from
  ${COMPOSE_SOURCE}
  Check your network connection and re-run."
	fi
	mv "${N8N_DIR}/compose.yml.tmp" "${N8N_DIR}/compose.yml"
}

# Sets NAME=VALUE in .env, replacing the existing line or appending one.
# .env is user state: nothing but the named line changes.
set_env_value() {
	if grep -q "^$1=" "${N8N_DIR}/.env"; then
		sed "s|^$1=.*|$1=$2|" "${N8N_DIR}/.env" >"${N8N_DIR}/.env.tmp"
		mv "${N8N_DIR}/.env.tmp" "${N8N_DIR}/.env"
	else
		append_env_line "$1=$2"
	fi
	chmod 600 "${N8N_DIR}/.env"
}

# Adds NAME=VALUE to .env unless a line sets NAME already: a value the user
# set, even an empty one, stays.
add_env_default() {
	grep -q "^$1=" "${N8N_DIR}/.env" && return 0
	append_env_line "$1=$2"
	ok "Added $1 to .env"
}

# Starts a new line first when the user's last line has no line break.
append_env_line() {
	[ -z "$(tail -c 1 "${N8N_DIR}/.env")" ] || printf '\n' >>"${N8N_DIR}/.env"
	printf '%s\n' "$1" >>"${N8N_DIR}/.env"
}

# Stack definition v1 hard-coded the sandbox image tags. Point them at
# N8N_SANDBOX_VERSION so --upgrade can move them, and switch the runner URL
# to https, which the sandbox service serves since 1.3. Only these lines
# change; the rest of compose.yml stays the user's.
migrate_compose_sandbox_pins() {
	# shellcheck disable=SC2016  # the literal ${N8N_SANDBOX_VERSION} is the point
	sed -e 's|\(ghcr\.io/n8n-io/n8n-sandbox-service-[a-z-]*:\)[0-9A-Za-z._-]\{1,\}|\1${N8N_SANDBOX_VERSION}|' \
		-e 's|^\( *SANDBOX_RUNNER_HTTP_BASE_URL: \)http://sandbox-runner-1:8080 *$|\1https://sandbox-runner-1:8080|' \
		"${N8N_DIR}/compose.yml" >"${N8N_DIR}/compose.yml.tmp"
	if cmp -s "${N8N_DIR}/compose.yml" "${N8N_DIR}/compose.yml.tmp"; then
		rm -f "${N8N_DIR}/compose.yml.tmp"
		return 0
	fi
	had_http=0
	grep -q 'SANDBOX_RUNNER_HTTP_BASE_URL: http://sandbox-runner-1:8080' "${N8N_DIR}/compose.yml" && had_http=1
	mv "${N8N_DIR}/compose.yml.tmp" "${N8N_DIR}/compose.yml"
	ok "Updated compose.yml: sandbox images now follow N8N_SANDBOX_VERSION"
	say "  ${DIM}compose.yml had the sandbox service images pinned to fixed tags. Those image"
	say "  lines now end in :\${N8N_SANDBOX_VERSION}, so this and future upgrades set the"
	say "  version through .env."
	[ "$had_http" -eq 0 ] || say "  The runner URL now uses https, which the sandbox service serves since 1.3."
	say "  Nothing else in compose.yml changed.${RESET}"
}

# The lines stack definition v3 added for the sandbox volume store, each block
# below a line that every earlier stack definition has.
STORE_TOP_VOLUME='  sandbox-api-data:'
STORE_API_ENV="      # Shared volumes, such as the Assistant's dependencies. Runners download
      # them from this URL; the API certificate must cover its host.
      SANDBOX_API_VOLUME_STORE: local
      SANDBOX_API_VOLUME_LOCAL_LISTEN_ADDR: ':8443'
      SANDBOX_API_VOLUME_LOCAL_URL: https://sandbox-api:8443"
STORE_API_VOLUME="      # The service's database, and the volume store in volumes/ below it.
      - sandbox-api-data:/var/lib/n8n-sandbox-api"
STORE_RUNNER_ENV="      # Volume cache limit: 2 GiB (the default is 20 GiB), room for about ten
      # n8n versions. The least recently used volume is removed first.
      SANDBOX_RUNNER_VOLUME_CACHE_MAX_BYTES: '2147483648'"

# Adds the volume store to a compose.yml from before stack definition v3, and
# marks the file v3, which adds nothing else. Only when each line it goes below
# is there exactly once in the place get-n8n.sh put it; otherwise compose.yml
# stays as it is and the user gets the lines to add. It also stays as it is when
# it has some of the lines but sets no store: the user turned the store off, and
# adding the lines again would repeat keys. Returns 0 when compose.yml (or .env)
# sets up a volume store.
migrate_compose_volume_store() {
	grep -q '^[^#]*SANDBOX_API_VOLUME_STORE' "${N8N_DIR}/compose.yml" "${N8N_DIR}/.env" && return 0
	if grep -Eq '^[^#]*(sandbox-api-data|SANDBOX_API_VOLUME_|SANDBOX_RUNNER_VOLUME_)' "${N8N_DIR}/compose.yml"; then
		say ""
		say "Note: compose.yml has some of the sandbox volume store lines, but"
		say "SANDBOX_API_VOLUME_STORE is not set, so this upgrade left it as it is."
		return 1
	fi
	if STORE_TOP_VOLUME="$STORE_TOP_VOLUME" STORE_API_ENV="$STORE_API_ENV" \
		STORE_API_VOLUME="$STORE_API_VOLUME" STORE_RUNNER_ENV="$STORE_RUNNER_ENV" awk '
		/^# compose-version: / { $0 = "# compose-version: 3" }
		/^[^ #]/ { top = $0; service = "" }
		top == "services:" && /^  [^ #]/ { service = $0 }
		{ print }
		top == "volumes:" && $0 == "  sandbox-tls:" {
			print ENVIRON["STORE_TOP_VOLUME"]; found++
		}
		service == "  sandbox-api:" && $0 == "      SANDBOX_API_RUNNER_CONTROL_GRPC_TLS_SERVER_NAME: sandbox-runner-1" {
			print ENVIRON["STORE_API_ENV"]; found++
		}
		service == "  sandbox-api:" && $0 == "      - sandbox-tls:/tls:ro" {
			print ENVIRON["STORE_API_VOLUME"]; found++
		}
		service == "  sandbox-runner-1:" && $0 == "      SANDBOX_RUNNER_CONTROL_GRPC_TLS_CLIENT_CA_FILE: /tls/runner/ca.crt" {
			print ENVIRON["STORE_RUNNER_ENV"]; found++
		}
		END { exit (found != 4) }
	' "${N8N_DIR}/compose.yml" >"${N8N_DIR}/compose.yml.tmp"; then
		mv "${N8N_DIR}/compose.yml.tmp" "${N8N_DIR}/compose.yml" || fail "could not update ${N8N_DIR}/compose.yml"
		ok "Updated compose.yml: added the sandbox volume store"
		say "  ${DIM}Sandboxes can now mount shared volumes, such as the Assistant's dependencies,"
		say "  instead of installing them. The sandbox service keeps them, and its database,"
		say "  in the new Docker volume sandbox-api-data.${RESET}"
		return 0
	fi
	rm -f "${N8N_DIR}/compose.yml.tmp"
	say ""
	say "Note: compose.yml was changed where get-n8n.sh adds the sandbox volume store,"
	say "so this upgrade left it as it is. Assistant sandboxes keep working, but they"
	say "install their dependencies each time instead of mounting them. To use the"
	say "volume store, add these lines to ${N8N_DIR}/compose.yml"
	say "and run this upgrade again."
	say "${DIM}At the end of the top-level 'volumes:':${RESET}"
	say "$STORE_TOP_VOLUME"
	say "${DIM}At the end of 'environment:' of the sandbox-api service:${RESET}"
	say "$STORE_API_ENV"
	say "${DIM}At the end of 'volumes:' of the sandbox-api service:${RESET}"
	say "$STORE_API_VOLUME"
	say "${DIM}At the end of 'environment:' of the sandbox-runner-1 service:${RESET}"
	say "$STORE_RUNNER_ENV"
	return 1
}

# Existing installs keep their compose.yml untouched, so when the published
# stack definition has moved on, say so instead of silently rewriting it.
# Best-effort: stays quiet if offline or if the user removed the version line.
check_compose_freshness() {
	[ -f "${N8N_DIR}/compose.yml" ] || return 0
	installed="$(compose_version <"${N8N_DIR}/compose.yml")"
	[ -n "$installed" ] || return 0
	latest="$(fetch "$COMPOSE_SOURCE" | compose_version)"
	[ -n "$latest" ] && [ "$latest" != "$installed" ] || return 0
	say ""
	say "Note: the n8n stack definition is now v${latest}; this install was generated"
	say "from v${installed}. Beyond the sandbox image tags and the sandbox volume"
	say "store, get-n8n.sh never rewrites an existing compose.yml."
	say "To review what changed: ${COMPOSE_HISTORY_URL}"
}

write_searxng_settings() {
	# The stock image serves HTML only; n8n's web search needs the JSON API.
	cat >"${N8N_DIR}/searxng-settings.yml" <<'EOF'
# Generated by get-n8n.sh. SearXNG configuration for the n8n AI assistant.
use_default_settings: true
search:
  formats:
    - html
    - json
EOF
}

compose() {
	docker compose -f "${N8N_DIR}/compose.yml" "$@"
}

# Docker Hub's anonymous pull rate limit is a common first-run failure, so
# turn it into recovery advice instead of a raw error dump. Consumes the log.
check_rate_limit() {
	grep -qiE 'toomanyrequests|rate ?limit' "$1" || return 0
	rm -f "$1"
	STEP="docker-hub-rate-limit"
	fail "Docker Hub pull rate limit reached — your configuration in ${N8N_DIR} is
  unaffected. Wait about an hour, then start n8n with:
    docker compose -f ${N8N_DIR}/compose.yml up -d
  Or 'docker login' with a Docker Hub account to raise the limit and re-run."
}

# Pull attached to the terminal so compose renders its in-place progress bars
# (capturing the output would drop compose into plain line mode). On failure,
# retry quietly to get the error text for classification — a rate-limited pull
# fails again instantly, a transient blip just succeeds on the retry.
compose_pull() {
	compose pull && return 0
	log="$(mktemp)"
	if compose pull -q >"$log" 2>&1; then
		rm -f "$log"
		return 0
	fi
	check_rate_limit "$log"
	rm -f "$log"
	fail "pulling images failed — see the output above; check your network and re-run."
}

# Quiet on success — compose's per-container status lines are only shown
# when something went wrong.
compose_checked() {
	log="$(mktemp)"
	if compose "$@" >"$log" 2>&1; then
		rm -f "$log"
		return 0
	fi
	cat "$log" >&2
	check_rate_limit "$log"
	rm -f "$log"
	fail "starting n8n failed — check 'docker compose -f ${N8N_DIR}/compose.yml logs'."
}

do_upgrade() {
	if [ ! -f "${N8N_DIR}/.env" ] || [ ! -f "${N8N_DIR}/compose.yml" ]; then
		fail "no existing install found in ${N8N_DIR} — run without --upgrade to install."
	fi

	target="${REQUESTED_VERSION:-$(resolve_n8n_version)}"
	current="$(sed -n 's/^N8N_VERSION=//p' "${N8N_DIR}/.env")"
	set_env_value N8N_VERSION "$target"
	ok "n8n version: ${current:-unset} -> ${target}"
	# Installs from before N8N_SANDBOX_VERSION carry the tag in compose.yml.
	current_sandbox="$(sed -n 's/^N8N_SANDBOX_VERSION=//p' "${N8N_DIR}/.env")"
	[ -n "$current_sandbox" ] ||
		current_sandbox="$(sed -n 's|.*n8n-sandbox-service-api:\([0-9A-Za-z._-]*\).*|\1|p' "${N8N_DIR}/compose.yml" | head -n1)"
	set_env_value N8N_SANDBOX_VERSION "$SANDBOX_VERSION"
	ok "sandbox service version: ${current_sandbox:-unset} -> ${SANDBOX_VERSION}"
	migrate_compose_sandbox_pins
	# Without the volume store, n8n can't publish the shared volume and logs a
	# warning every 15 minutes, so n8n's settings come only with the store.
	if migrate_compose_volume_store; then
		add_env_default SANDBOX_API_VOLUME_LOCAL_SIGNING_KEY "$(gen_signing_key)"
		add_env_default N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_ENABLED true
		add_env_default N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING true
	fi
	check_compose_freshness

	if [ "$NO_START" -eq 1 ]; then
		say ""
		say "Not restarting (--no-start). To apply the upgrade:"
		say "  docker compose -f ${N8N_DIR}/compose.yml pull && docker compose -f ${N8N_DIR}/compose.yml up -d"
		exit 0
	fi

	say "Pulling images..."
	STEP="image-pull"
	compose_pull
	STEP="container-start"
	compose_checked up -d --quiet-pull
	ok "Restarted with n8n ${target} and sandbox service ${SANDBOX_VERSION}"
}

wait_for_n8n() {
	printf 'Waiting for n8n to become ready (first boot pulls images and runs migrations) ...'
	waited=0
	while [ "$waited" -lt 180 ]; do
		if http_get "http://127.0.0.1:${N8N_PORT}/healthz"; then
			printf ' %s\342\234\223%s\n' "$GREEN" "$RESET"
			return 0
		fi
		sleep 3
		waited=$((waited + 3))
	done
	printf '\n'
	return 1
}

print_summary() {
	cat <<EOF

${BOLD}n8n is running at:${RESET} ${CYAN}http://localhost:${N8N_PORT}${RESET}
${BOLD}Data stored in:${RESET}    ${N8N_DIR} ${DIM}(Docker volume: n8n-data)${RESET}
${BOLD}Config files:${RESET}      ${N8N_DIR}/compose.yml, ${N8N_DIR}/.env

${BOLD}To stop:${RESET}  docker compose -f ${N8N_DIR}/compose.yml down
${BOLD}To start:${RESET} docker compose -f ${N8N_DIR}/compose.yml up -d
${DIM}More everyday commands: ${DOCS_EVERYDAY_URL}${RESET}

${YELLOW}${BOLD}Security notes:${RESET}
  - Only port ${N8N_PORT} (n8n) should ever be reachable from the internet.
  - The sandbox runner is privileged Docker-in-Docker — never publish its ports.

This setup is meant to try n8n locally. For production (TLS, Postgres, queue
mode) see ${DOCS_HOSTING_URL}

${DIM}get-n8n.sh v${SCRIPT_VERSION} — source: ${SOURCE_URL}${RESET}

${GREEN}➜${RESET}  ${BOLD}All set! Open ${CYAN}http://localhost:${N8N_PORT}${RESET}${BOLD} in your browser to get started.${RESET}
EOF
}

main() {
	parse_args "$@"
	check_deps

	if [ -f "${N8N_DIR}/compose.yml" ] || [ -f "${N8N_DIR}/.env" ]; then
		if [ "$UPGRADE" -eq 1 ]; then
			do_upgrade
			STEP="n8n-readiness-timeout"
			wait_for_n8n || fail "n8n did not become ready — check 'docker compose -f ${N8N_DIR}/compose.yml logs n8n'."
			print_summary
			exit 0
		fi
		say "Found an existing install in ${N8N_DIR} — leaving it untouched."
		say ""
		if http_get "http://127.0.0.1:${N8N_PORT}/healthz"; then
			say "n8n is already running at: http://localhost:${N8N_PORT}"
		else
			say "To start it:  docker compose -f ${N8N_DIR}/compose.yml up -d"
			say "Once started, n8n runs at: http://localhost:${N8N_PORT}"
		fi
		say "To upgrade:   curl -fsSL https://get.n8n.io | sh -s -- --upgrade"
		say "To uninstall: docker compose -f ${N8N_DIR}/compose.yml down -v && rm -rf ${N8N_DIR}   # DELETES all n8n data"
		check_compose_freshness
		exit 0
	fi
	[ "$UPGRADE" -eq 0 ] || fail "no existing install found in ${N8N_DIR} — run without --upgrade to install."

	if [ -d "${N8N_DIR}" ] && [ -n "$(ls -A "${N8N_DIR}")" ]; then
		fail "${N8N_DIR} exists and is not empty — refusing to write into it.
  Pick another directory with: N8N_DIR=./some-dir sh get-n8n.sh"
	fi
	if [ "$NO_START" -eq 0 ] && port_in_use; then
		fail "something is already listening on port ${N8N_PORT} — stop it first, or use --no-start
  and adjust the port mapping in ${N8N_DIR}/compose.yml before starting."
	fi

	INSTALL_VERSION="${REQUESTED_VERSION:-$(resolve_n8n_version)}"
	mkdir -p "${N8N_DIR}"
	STEP="stack-definition-download"
	write_compose
	STEP=""
	ok "Created ${N8N_DIR}/compose.yml"
	write_searxng_settings
	ok "Created ${N8N_DIR}/searxng-settings.yml"
	write_env
	ok "Created ${N8N_DIR}/.env (unique secrets generated)"

	if [ "$NO_START" -eq 1 ]; then
		say ""
		say "Not starting (--no-start). When ready:"
		say "  docker compose -f ${N8N_DIR}/compose.yml up -d"
		exit 0
	fi

	say "Pulling images (this can take a few minutes on first run)..."
	STEP="image-pull"
	compose_pull
	STEP="container-start"
	compose_checked up -d --quiet-pull
	ok "Started n8n ${INSTALL_VERSION} and sandbox services"
	STEP="n8n-readiness-timeout"
	wait_for_n8n || fail "n8n did not become ready — check 'docker compose -f ${N8N_DIR}/compose.yml logs n8n'."
	print_summary
}

# main is called on the last line so a truncated download executes nothing.
main "$@"
