# Release volume packaging

This package builds read-only volume archives for GitHub Releases. It needs Node,
GNU tar, and gzip.

## Add a recipe

Add a directory under `recipes/` for the recipe and its files. Its `index.mjs`
must have a default export that provides:

- `name(version, architecture)`: Return the archive name without `.tar.gz`.
- `stage({ directory, inputDirectory, sourceImage, version, architecture, run })`:
  Populate the empty directory. `inputDirectory` can hold files from another
  build job. Recipes that support `sourceImage` can stage files from an image.
- `smokeTest({ directory, version, architecture, run })`: Check the extracted archive. Throw
  an error if it cannot run as a volume.

Use `run(command, args, options)` to call external tools. The recipe chooses the
target platform and owns its dependencies and manifest. The packer rejects
unsupported files and symlinks that leave the archive. It stores hard-linked
and sparse files as regular tar entries. The total logical file size must not
exceed 8 GiB, including holes and each copy of a hard-linked file. The packer
makes the archive available only after the smoke test passes.

Run `pnpm --filter @n8n/packaging test` to test the packer. On macOS, first run
`brew install gnu-tar`. The packer detects both `tar` and `gtar`. Set
`VOLUME_TAR` if GNU tar is not on `PATH`.

## Build the Assistant volume locally

Start with a built checkout. The recipe needs Docker Buildx. Its Dockerfile
uses a Linux Node 24 base image for installation and smoke testing.

```sh
pnpm --filter @n8n/packaging preview:assistant
pnpm --filter @n8n/packaging preview:assistant --architecture arm64
```

The command runs the same staging script and packer as the checkout-only preview.
It reads the version from the built checkout and prints the tarball path,
SHA-256, and output directory. Each run keeps its tarball in a new directory
under the Git-ignored `packages/packaging/.output/` by default. Use
`--output <directory>` to choose a destination, or `--source <built-checkout>`
to use the build outputs from a separate checkout. Nothing is uploaded.

The smoke test links `node_modules` from a read-only mount and builds a sample
workflow with networking disabled. It does not create a sandbox on stage.
AMD64 uses `n8n-assistant-<version>.tar.gz`. ARM64 uses
`n8n-assistant-<version>-linux-arm64.tar.gz`.

The Assistant manifest contains the n8n version and the workspace content hash
of `package.json`, `tsconfig.json`, `build.mjs`, and `workflow-diagnostics.mts`,
keyed by filename. The smoke test requires the manifest version to match the
requested version. Each release attaches `<archive>.sigstore.json` alongside the
archive so consumers can verify the Sigstore attestation bundle offline and
compare the manifest version with the GitHub release tag.

For a preview from a published image, pass its immutable reference to the CLI:

```sh
node packages/packaging/cli.mjs --recipe assistant --version "$version" \
  --source-image "$image_at_digest" --output "$work/output"
```

The recipe uses the image's installed Instance AI package to stage the files.
Set `--architecture arm64` to use that platform's image from the image index.

The packer produces the same digest for the same staged files. The Assistant
recipe installs without a lockfile, so fresh installs can resolve different
transitive versions. Reuse the retained CI archive when retrying an upload.

## Build the code runtime volume locally

The sandbox service mounts this volume at `/mnt/code-runtime`. It holds:

- the official Node.js binary for Linux (glibc),
- `libatomic.so.1`, because the code base image does not have it,
- the V8 startup snapshot of `@n8n/code-runtime-js`,
- the license notices of the software that it holds,
- the runtime registry,
- `.code-runtime-manifest.json`, with the n8n version.

The archive of each release holds its version, so no two releases share a digest.

The archive name is `n8n-code-runtime-js-<version>-<architecture>`. The version
is in lower case, with each `+` replaced by `_`.

Each n8n release attaches the archive and its `<archive>.sigstore.json` for
`amd64` and `arm64` to its GitHub Release. n8n downloads the archive from this
URL, so do not change the archive name:

```
https://github.com/n8n-io/n8n/releases/download/n8n@<release-version>/n8n-code-runtime-js-<archive-version>-<architecture>.tar.gz
```

`<release-version>` is the n8n version as it is, for example `2.42.0-RC.1+build5`.
`<archive-version>` is the version in the archive name, for example
`2.42.0-rc.1_build5`.

This package does not name the volume. The publisher of the archive gives the
volume the name `code-runtime-n8n-js-<version>`, without the architecture. n8n
can be the publisher: see `packages/modules/code-sandbox/backend/README.md`.

Build on a machine of the target architecture, with Docker Buildx:

```sh
pnpm exec turbo run build --filter=@n8n/code-runtime-js
version=$(node -p 'require("./packages/cli/package.json").version')
node packages/packaging/cli.mjs --recipe code-runtime --version "$version" \
  --architecture arm64 --input packages/@n8n/code-runtime-js/dist --output "$work/output"
```

Rules:

- A snapshot starts only on the Node.js binary that built it.
- Two builds of one version give two digests. Build each release one time for
  each architecture, and reuse the archive.
- The node image pin in the recipe's Dockerfile must equal `NODE_VERSION` in
  `docker/docker-bake.hcl`. A packaging test compares them.

The smoke test starts the runtime as user `1000:1000`, on the sandbox base
image, without Node.js and without network. The runtime must send its ready
message, run a task with the right result, and stop when its control socket
closes.

## Preview an Assistant volume in GitHub Actions

Once this workflow is on the default branch, run **Release: Preview Assistant
volume**. Enter a release tag such as `n8n@3.5.1` to use the published image.
The workflow resolves the image tag to a digest before it builds the archive.
Leave `release-tag` blank to build from the selected checkout without
verifying parity with a published image.

```sh
gh workflow run release-preview-assistant-volume.yml -f release-tag=n8n@3.5.1 -f architecture=arm64
```

Download `volume-assistant-<version>-<architecture>-<attempt>` from the run's
**Artifacts** section. It contains the smoke-tested `.tar.gz`. The default
architecture is `amd64`. This workflow does not modify the GitHub Release.
