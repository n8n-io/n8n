#!/usr/bin/env bash
# Feed sources over stdin. No checkout, Docker mounts or network in the compiler.
set -euo pipefail

docker run --rm --pull=never --network none -i local/n8n-native-compiler:poc sh -ec '
  mkdir /build && cd /build
  tar xf -
  cd "$1"
  case "$2" in
    isolated_vm.node) node "$NODE_GYP" rebuild --release -j max >&2 ;;
    node_sqlite3.node) node "$NODE_GYP" rebuild --release >&2 ;;
    confluent-kafka-javascript.node) BUILD_LIBRDKAFKA=0 node "$NODE_GYP" rebuild --release >&2 ;;
    *) exit 1 ;;
  esac
  cat "build/Release/$2"
' sh "$1" "$2" < "$3" > "$4"
test -s "$4"
