# Blacksmith native cache experiment

How much time does a fresh runner save if Bazel restores the native bindings?
Push `poc/blacksmith-rules-img` to run `Docker: Bazel cache PoC`. The two
4-vCPU Linux jobs build the application independently. They do not publish an image.

1. Bake builds a compiler from the pinned Node builder and the n8n Dockerfile.
   The cache key includes the builder pin, toolchain recipe, architecture, installed
   Alpine package list, compile script and normalized sources for each addon.
2. Bazel builds `//:native`. Three independent actions run node-gyp in containers
   without network access. A CLI change does not invalidate these actions.
3. The first runner requires three local builds. It uploads only the native Bazel
   disk cache as a one-day artifact. The second runner requires three disk hits
   and identical SHA-256 hashes for all three binaries.
4. Both runners give the bindings to Bake as a named context. The generated
   Dockerfile keeps the production COPY destinations. BuildKit skips its own
   native build. Each job assembles a rules_img image and tests the n8n version,
   isolated-vm, SQLite and Kafka without network access.

Compare the native steps first. Then include compiler setup, cache transfer and
image assembly. The build and restore measurements include Bazel startup. They
are not a comparison with an existing Docker layer hit. Read the execution log,
not compiler output: Bazel can replay stderr from a cache hit.

Blacksmith makes the managed cache read-only on this branch. This benchmark
uses a separate disk cache for native actions. It does not measure managed cache
latency. Keep branch protection on. To test the managed service, seed it from a
trusted branch and check for remote hits instead of disk hits.

## Local check

Use Bash, Docker, Python 3, jq, sha256sum and pnpm. Run from the repository root:

~~~sh
pnpm build:n8n
bash docker/bazel-poc/tools.sh
(cd docker/bazel-poc && pnpm dlx @bazel/bazelisk@1.28.1 build //:native --action_env=PATH --action_env=HOME)
bash docker/bazel-poc/prepare.sh
cd docker/bazel-poc
pnpm dlx @bazel/bazelisk@1.28.1 run //:load
~~~

On Apple Silicon, add `--platforms=//:linux_arm64` to the load command.
Use a dedicated Docker daemon. Do not change the local compiler tag between
setup and compilation. The PoC uses Alpine packages from the current repository.

## Limits

This build flattens the runtime filesystem. It does not reproduce all production
image metadata, other variants, signing or provenance. Keep release builds on
trusted runners. Promote the tested registry digest, not a cache entry. A nightly
job can pull that digest if the platform and variant match. Coverage, pointer
compression and the test controller can require different images.
