# Release volume packaging

This package builds read-only volume archives for GitHub Releases. It needs Node,
GNU tar, gzip, and Python 3 on a filesystem that supports `SEEK_HOLE`.

## Add a recipe

Add an ES module to `recipes/` with a default export that provides:

- `name(version)`: Return the volume name without `.tar.gz`.
- `stage({ directory, inputDirectory, version, run })`: Populate the empty
  directory. The optional input directory holds files from another build job.
- `smokeTest({ directory, version, run })`: Check the extracted archive. Throw
  an error if it cannot run as a volume.

Use `run(command, args, options)` to call external tools. The recipe chooses the
target platform and owns its dependencies and manifest. The packer rejects
unsupported files and symlinks that leave the archive. It stores hard-linked
files as regular files. It writes the archive only after the smoke test passes.

Run `pnpm --filter @n8n/packaging test` to test the packer. Set `VOLUME_TAR=gtar`
if GNU tar is installed under that name.

## Build the Assistant volume locally

Start with a built checkout and an empty working directory. The recipe needs
Docker and uses the Linux AMD64 Node 24 image for installation and smoke testing.

```sh
work=$(mktemp -d)
version=3.0.0-local
node packages/packaging/recipes/stage-assistant-volume.cjs "$work/input"
node packages/packaging/cli.mjs --recipe assistant --version "$version" \
  --input "$work/input" --output "$work/output"
```

The smoke test links `node_modules` from a read-only mount and builds a sample
workflow with networking disabled. It does not create a sandbox on stage.
If Docker runs in a VM, set `TMPDIR` to a directory that the VM can mount.

The packer produces the same digest for the same staged files. The Assistant
recipe installs without a lockfile, so fresh installs can resolve different
transitive versions. Reuse the retained CI archive when retrying an upload.
