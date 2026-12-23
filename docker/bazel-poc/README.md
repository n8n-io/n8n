# Blacksmith image cache experiment

Can a second runner load the same n8n image without compressing its layers again?
This tests one Linux development image. It does not publish an image or change a release job.

## Run on Blacksmith

Push the branch `poc/blacksmith-rules-img` to run `Docker: Bazel cache PoC`.
The workflow also supports manual runs after it is on the default branch.
Check [Blacksmith caching](https://app.blacksmith.sh/settings/caching) first.
The Bazel and Buck2 cache must be on. If only the default branch can write,
a feature branch cannot seed a new entry. Do not relax that policy for this test.

1. The first runner uses Turbo and pnpm to build the application. Bake uses the
   existing pins and native build stages. A temporary Dockerfile splits the
   filesystem at the CLI copy. Bazel compresses the runtime and CLI separately,
   creates an OCI manifest, loads Docker and tests the CLI and native modules.
2. The second runner gets **only the two input tars**, not the image, Bazel
   outputs or a disk cache. It repeats the Bazel and Docker steps. The job fails
   unless both compression actions and the manifest report remote hits and the
   OCI digest matches. See both job summaries and the input hashes in the logs.

The input transfer is an experimental control. It does not demonstrate that two
independent application builds produce the same bytes or that CI is faster.
Compare input hashes across runs. Include export, transfer and Docker load time
when comparing this with the current Bake and image archive path. A CLI-only
change should change the CLI and manifest digests but not the runtime digest.

## Run locally

Use a Linux Docker daemon, pnpm, jq and Bash. From the repository root:

~~~sh
pnpm build:n8n
bash docker/bazel-poc/prepare.sh
cd docker/bazel-poc
pnpm dlx @bazel/bazelisk@1.28.1 run //:load
docker run --rm --pull=never --network none docker.io/local/n8n:rules-img-poc --version
~~~

On Apple Silicon, add `--platforms=//:linux_arm64` to the Bazel command.
The target platform must match the Linux filesystem that Bake exports.

## Limits

This build flattens the runtime filesystem. It does not reproduce all production
image metadata, other variants, signing or provenance. Keep release builds on
trusted runners. Promote the tested registry digest, not a cache entry. A nightly
job can pull that digest if the platform and variant match. Coverage, pointer
compression and the test controller can require different images.
