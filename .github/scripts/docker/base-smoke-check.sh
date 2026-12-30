#!/bin/sh
# Check the base before n8n adds Node and npm. Pass the Bake stage as $1.
set -eu

fail() {
	echo "$*" >&2
	exit 1
}

require_file() {
	[ -s "$1" ] || fail "Missing or empty file: $1"
}

# Check the image filesystem, not the mounts that Docker adds at runtime.
privileged=$(find / -xdev -type f \( -perm -4000 -o -perm -2000 \) -print)
[ -z "$privileged" ] || fail "Unexpected setuid or setgid files: $privileged"

for bin in node nodejs npm npx apk apt apt-get dpkg; do
	if command -v "$bin" >/dev/null; then
		fail "Unexpected command in base image: $bin"
	fi
done
for bin in git ssh tini c_rehash tar gzip; do
	command -v "$bin" >/dev/null || fail "Not on PATH: $bin"
done
tini -s -- true
[ "$(id -u node)" = 1000 ] || fail 'User node does not have uid 1000'
[ "$(id -g node)" = 1000 ] || fail 'User node does not have gid 1000'
require_file /etc/ssl/certs/ca-certificates.crt
arial=/usr/share/fonts/truetype/msttcorefonts/Arial.ttf
require_file "$arial"

# Community package installation extracts .tgz files with tar and gzip.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/package" "$tmp/extracted"
echo ok > "$tmp/package/hello.txt"
tar -czf "$tmp/pkg.tgz" -C "$tmp" package
tar -xzf "$tmp/pkg.tgz" -C "$tmp/extracted" --strip-components=1
[ "$(cat "$tmp/extracted/hello.txt")" = ok ] || fail 'Unexpected tar contents'

# Check that the scanner can identify the OS and read its package inventory.
# shellcheck source=/dev/null
. /etc/os-release
[ "$ID" = "$1" ] || fail "Expected $1, found $ID"
case "$ID" in
	alpine)
		require_file /lib/apk/db/installed
		require_file /usr/lib/librdkafka.so.1
		;;
	debian)
		require_file /var/lib/dpkg/status
		# Execute Command uses /bin/sh -c. Existing Debian workflows use Bash syntax.
		/bin/sh -c '[[ -f /etc/os-release ]]' || fail 'Expected Bash syntax in /bin/sh'
		[ "$(printf 'é' | wc -m)" = 1 ] || fail 'Expected UTF-8 character counting'
		[ "$(printf 'Z\na\n' | sort | head -n 1)" = a ] || fail 'Expected en_US sort order'
		# Vendor clients load libaio. The bundled librdkafka loads the other libraries.
		for lib in libaio.so.1 libsasl2.so.2 libssl.so.3 libcrypto.so.3 liblz4.so.1 libzstd.so.1 libxxhash.so.0 libz.so.1; do
			require_file /usr/lib/*-linux-gnu/"$lib"
		done
		# The Edit Image node uses Arial by default.
		gm convert -size 200x50 xc:white -font "$arial" -pointsize 18 \
			-draw "text 10,30 'smoke'" "$tmp/smoke.png"
		require_file "$tmp/smoke.png"
		;;
	*) fail "Unknown base stage: $ID" ;;
esac

echo "$ID base smoke check passed ($(uname -m))."
