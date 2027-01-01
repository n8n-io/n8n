# @n8n/backend-module-code-sandbox

Runs code tasks, for example of the Code node, on the code sandbox service.

```bash
pnpm turbo typecheck --filter=@n8n/backend-module-code-sandbox
pnpm turbo lint --filter=@n8n/backend-module-code-sandbox
pnpm turbo test --filter=@n8n/backend-module-code-sandbox
```

Go through Turbo. It builds this package's workspace dependencies first.

For the Task API v1 integration tests, see the [sandbox contract suite](../contract-tests/README.md).

## Runtime volume

A code sandbox gets its runtime from a shared volume of the sandbox service.
The volume name is `code-runtime-n8n-js-<version>`. In the name, the version is
in lower case, and each `+` changes to `_`.

When `N8N_CODE_SANDBOX_VOLUME_PUBLISHER_API_KEY` is set, a system task looks
for the volume each minute. If the sandbox service has no volume with the name,
the task gets the archive and publishes it. Without the key, n8n has no such
task, and another job must publish the volume.

- The archive comes from `N8N_CODE_SANDBOX_JS_RUNTIME_VOLUME_URL`. Without it,
  the archive comes from the GitHub Release of the n8n version, for the CPU
  architecture of n8n.
- The task does not replace a volume. To replace one, delete it on the sandbox
  service first.
- The sandbox service must have the CPU architecture of the archive.
- When the sandbox service refuses the archive with a 4xx status, the task
  does not get the archive of that URL again for one hour. A restart of n8n
  removes this wait. This wait does not apply to a 429 status or to a
  `publish_in_progress` answer. The next occurrence tries again.
- A failed occurrence does not stop n8n. Code tasks fail until an occurrence
  publishes the volume.

## Import rules

- Do not import from `packages/cli` or from the `n8n` package.
- Declare each workspace and third-party import in this package.
- Export APIs for other packages from `src/index.ts`.
