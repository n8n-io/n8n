# Sandboxing in Instance AI

Instance AI uses a remote sandbox workspace to build workflows from
`@n8n/workflow-sdk` source. The sandbox keeps file writes and command execution
off the n8n host. Workflow building is unavailable when sandboxing is disabled.

Agent building is separate. `agent_builder_build_agent` delegates to
`AgentsBuilderService` in the agents module and does not use the Instance AI
sandbox.

## Architecture

```mermaid
graph LR
    Agent[Instance AI orchestrator] --> Lazy[Lazy runtime Workspace]
    Lazy --> Service[InstanceAiSandboxService]
    Service --> Shared[Thread-scoped Workspace]
    Shared --> FS[Workspace filesystem]
    Shared --> Cmd[Workspace sandbox]
    FS --> Provider[Configured sandbox provider]
    Cmd --> Provider
    Provider --> N8n[n8n sandbox service]
    Provider --> Daytona[Daytona]
```

`@n8n/agents` supplies the `Workspace`, filesystem, and sandbox abstractions.
`@n8n/instance-ai` supplies setup and workflow compilation. The CLI module
selects credentials, creates the provider configuration, and owns the
thread-scoped lifecycle.

The runtime attaches a lazy workspace to the orchestrator. The remote sandbox
is created only when the agent first uses a workspace capability. Instance AI
exposes this core workspace tool set:

- `workspace_read_file`
- `workspace_read_files` (several files or line ranges in one call)
- `workspace_read_tool_result`
- `workspace_write_file`
- `workspace_str_replace_file`
- `workspace_edit_files` (several writes and replacements in one call)
- `workspace_execute_command`

The underlying `Workspace` supports more filesystem operations. The lazy
runtime filters the model-facing set to `CORE_WORKSPACE_TOOL_NAMES`.

## Providers

### n8n sandbox service

`n8n-sandbox` is the default provider. The service manages remote sandbox
containers through its HTTP API. Instance AI assigns each thread a stable
UUIDv5 sandbox ID. A process can derive the same ID after a restart or on
another main.

The provider supports file operations and command execution. It does not need
an interactive process API for the workflow build path.

`N8N_INSTANCE_AI_SANDBOX_EPHEMERAL=true` asks the service to delete a sandbox
once it goes idle instead of stopping it. Ephemeral mode is optional and is
disabled by default.

### Daytona

`daytona` is the explicit alternate provider. Instance AI assigns each thread
a deterministic name and labels. Direct mode resolves a Daytona API key from
admin settings or environment variables. Proxy mode gets short-lived provider
tokens from the managed AI service.

In direct mode, Instance AI builds from the configured image. The default image
is `daytonaio/sandbox:0.5.0`. In proxy mode, it uses an explicit snapshot or the
versioned snapshot `n8n/instance-ai:<n8nVersion>`. Proxy mode cannot upload an
image-build context. A missing or unusable snapshot therefore fails sandbox
creation.

Daytona lifecycle values control auto-stop, auto-archive, and auto-delete.
`N8N_INSTANCE_AI_SANDBOX_EPHEMERAL=true` asks Daytona to delete a sandbox when
it stops, which supersedes the auto-delete interval.

## Thread-Scoped Lifecycle

Each conversation thread has one shared remote sandbox and workspace.

1. A workspace tool or workflow build requests the lazy workspace.
2. `InstanceAiSandboxService` resolves the current provider configuration.
3. The service reuses a matching cached entry or creates the deterministic
   thread sandbox.
4. The service initializes the workspace once.
5. Runs and background tasks in the same thread reuse the entry.
6. Idle cache expiry removes only the in-process entry.
7. A later use can reattach to the same provider sandbox by its deterministic
   identity.

The cache TTL defaults to 15 minutes. Active runs, suspended runs, and running
background tasks keep the entry alive. A TTL of `0` disables this cache
eviction.

Cache eviction does not destroy the remote sandbox. Daytona reclaims remote
state through its configured lifecycle. Remote reclamation for the n8n sandbox
service is governed by that service's deployment policy, outside Instance AI.

### Outbound network access

`N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED`, or the switch in Settings >
Assistant, controls outbound network access from Assistant sandboxes on both
runtimes.

- When egress is off, the sandbox is created with `egress: 'none'`. On Daytona
  this sets `networkBlockAll`.
- A sandbox without egress has its own identity: `assistant-<threadId>-noegress`
  on the Agents runtime and `instance-ai-<threadId>-noegress` on v1, and a
  UUIDv5 of that name on the n8n sandbox service. The v1 name does not start
  with `instance-ai-thread-`, because that name with the suffix is 64
  characters. Providers reattach a sandbox by its identity and keep the egress
  setting it was created with. Sandboxes with egress keep their names.
- The name prefix and the thread id are never cut. Only Daytona puts the
  prefix in the name. With egress off on Daytona, the prefix can have at most
  7 characters, so the name fits in 63 characters. Startup and Settings check
  this limit. The v1 name is longer: there the prefix can
  have at most 5 characters, and n8n checks this only when it creates a v1
  sandbox.
- Workspace setup cannot run `npm install` without egress. Use the shared
  volume (n8n sandbox service) or the prebuilt snapshot (Daytona) for the
  n8n version.
- The system prompt tells the agent that the sandbox has no network access.

Explicit thread cleanup destroys a cached workspace. Then the service
recomputes the identities of the thread for both egress settings and deletes
the sandboxes that are not cached. On Daytona it deletes by name. Through the
assistant proxy, it needs the user ID of the thread, because the proxy
authenticates as that user. Expired-thread cleanup passes the thread owner.
Through the proxy without a user ID, an uncached Daytona sandbox is left to
Daytona lifecycle management.

Service shutdown stops local expiry timers but deliberately leaves remote
sandboxes available for a restarted process to reuse.

Settings changes invalidate the in-process cache. In-flight users retain the
entry that they already resolved.

## Workspace Initialization

Initialization is lazy and idempotent. A marker file prevents repeated base
setup. Knowledge-base content is refreshed when an existing sandbox is
reattached. Initial setup creates or materializes:

| Path                   | Purpose                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| `package.json`         | Pinned `@n8n/workflow-sdk`, `tsx`, `typescript`, and Node type dependencies in normal mode |
| `tsconfig.json`        | Strict TypeScript configuration                                                            |
| `build.mjs`            | Workflow SDK execution and JSON conversion                                                 |
| `node-types/index.txt` | Searchable node-type catalog                                                               |
| `src/`                 | Workflow source files                                                                      |
| `chunks/`              | Reusable source modules                                                                    |
| `knowledge-base/`      | Best-practice, template, and SDK reference material                                        |
| `.sandbox-initialized` | Setup marker                                                                               |

The Daytona image or versioned snapshot includes the stable workspace files
and installed dependencies. The node-type catalog is written after sandbox
creation because it is instance-specific and too large for the Daytona image
request.

The release snapshot packs the workflow SDK and its runtime workspace
dependencies from the release checkout. Its `package.json` installs these local
tarballs instead of waiting for the same versions to become available from npm.
The snapshot context and the n8n image build both include the tarballs and a
manifest with a SHA-256 digest for each tarball. Daytona stages a new image
context if the tarball contents change, even when the package version stays the
same. This does not replace an existing named snapshot.

Run this focused smoke test without the release pipeline or Daytona credentials:

```sh
pnpm --filter @n8n/instance-ai test:snapshot-packages
```

The smoke test builds the SDK dependency graph, packs the same packages as the
release snapshot, installs them in a temporary workspace, and rejects any n8n
workspace package that resolves from the npm registry.

To test the complete remote Daytona image build from a branch, dispatch the
snapshot workflow in verification mode:

```sh
gh workflow run release-build-daytona-snapshot.yml \
  --ref <branch> \
  -f n8n_version=<version> \
  -f verify_image_only=true
```

This mode uses the dev Daytona environment. It builds the branch's image as a
uniquely named, non-versioned verification snapshot. It requires the snapshot
to become active and then deletes it. It does not publish or retain a release
snapshot.

The knowledge base has a manifest with a content hash. Setup compares the
manifest hash with the expected hash. When the hashes do not match, setup
writes the bundle again and writes the manifest last. A matching manifest is
trusted, and setup reads no other bundle file. Each cached sandbox entry keeps
the result, so later runs do not read the manifest again.

Skills are not stored in the sandbox. `load_skill` serves built-in text from memory.
Built-in knowledge paths, such as `knowledge-base/index.json`, are relative to the
workspace root.

Hub skills require the `skills`, `agents`, and `instance-ai` modules, and
`N8N_AGENTS_SKILLS_HUB_ENABLED=true` at startup. Discovery reads summaries only. Instructions load
when a skill is selected. Markdown reference bodies load separately through
`load_skill({ skillId, filePath })`. Both reads use the version selected for the
turn and check current access. Paths under `.n8n/skills/hub/<stable-id>/` are virtual
identifiers. No files are written to the workspace.

With `N8N_LOG_LEVEL=debug`, these messages show the bundle file traffic:

| Message                             | Content                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `Checked prebaked workspace bundle` | Decision (`reused`, `cached`, `stale`, `missing`, `invalid`) and hashes |
| `Wrote workspace bundle`            | Bundle hash, file count, bytes, and duration                            |
| `Read workspace file`               | Path, transport, result, bytes, and duration                            |
| `Wrote workspace file`              | Path, transport, bytes, and duration                                    |
| `Wrote workspace files`             | File count, bytes, and duration of a batch write                        |

When `N8N_INSTANCE_AI_SANDBOX_LINK_SDK` is enabled for local development,
Instance AI packs and installs the local `@n8n/utils`, `@n8n/errors`,
`n8n-workflow`, and `@n8n/workflow-sdk` packages. Build those packages before
starting a new thread.

## Workflow Build Path

The `workflow_builder_build_workflow` tool reads TypeScript (`.ts` or `.tsx`) or WorkflowJSON
(`.json`) from the runtime workspace. The conventional filenames are
`.workflow.ts` and `.workflow.json`.

For TypeScript source, `compileWorkflowSource()` copies or resolves the source
inside the workspace and runs:

```text
node --import tsx build.mjs <source-file>
```

`build.mjs` imports the default workflow, calls `validate()`, converts it with
`toJSON({ tidyUp: true })`, and returns declared pin-data fixtures when present.
The tool then performs server-side workflow validation, resolves credentials,
and saves the workflow through the backend service.

If source construction or source validation fails, the tool runs supplemental
TypeScript diagnostics after automatic import recovery. This pass checks the
requested file and its imports. It uses the sandbox compiler options and the
installed SDK declarations. It uses the pinned TypeScript 7.0.2 experimental
async API. Verify the API contract before upgrading. It does not check unrelated
workflow files or execute the source. Chat-model and node-group validation
failures do not start this pass.

The package includes `assets/workflow-diagnostics.mts` as a source asset.
Setup copies it into new sandboxes as `workflow-diagnostics.mts`.
Snapshot builds include this file. The tool runs it with `node --import tsx`.
The worker extends the sandbox's `tsconfig.json` and selects the requested file.
Worker changes do not require a package build before testing from source.

Initialized sandboxes keep their existing compiler and files. Sandboxes without
the worker or pinned compiler return the original build errors. They receive
supplemental diagnostics after they are recreated.

The original errors appear first. Compiler findings include the file, line,
column, and TypeScript error code. Exact duplicates are removed. The compiler
runs in a sandbox Node process and starts a native compiler. The JavaScript heap
limit is 512 MB; this does not limit native compiler memory. The sandbox provider
enforces a five-second command timeout. A six-second host guard stops waiting if
the provider does not respond. Compiler failures and timeouts preserve the
original build errors. User cancellation still stops the build.

The async API collects the native process exit status after normal completion.
In n8n sandbox image 1.3.0, forced termination can leave exited native processes
unreaped under PID 1. The provider stops execution, but its init process must
also collect these exit records.

Successful builds do not run this pass. A source construction error prevents
graph validation, so this pass cannot report graph checks that did not run.
Node schema errors include all available findings from the selected variant.
Discriminator errors retain the guidance for valid variants.

For WorkflowJSON source, the tool parses the JSON directly and then applies the
same server-side save controls. There is no host-side TypeScript build fallback
when the sandbox is unavailable.

## Boundaries

The runtime sandbox is not the user's browser. The sandbox is a
private provider workspace for Instance AI. Browser Use exposes tools in the
user's browser under extension permissions.

Sandbox isolation does not grant product authorization. Backend services still
apply RBAC, project scope, session grants, and HITL confirmation rules.

The workspace is for Instance AI build work. It is not a general user
workload platform.

## Tracing

Sandbox operations use the active Instance AI trace. Each span inherits the
thread metadata. The sandbox does not retain a turn's trace handle.

| Operation                              | Trace data                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| Acquire and start                      | Provider, sandbox ID, cached reuse, shared acquisition, duration, and errors              |
| Initialize workspace                   | Marker check, node catalog, base files, dependency installation, and optional SDK linking |
| Sync knowledge base                    | Bundle hash, file counts, byte counts, reuse or upload, and manifest check result         |
| Read, write, and edit files            | File operations under the existing tool span, paths, byte counts, and errors              |
| Execute commands and compile workflows | Command size, exit code, timeout or cancellation, compile result, and bounded diagnostics |
| Retry and fallback                     | File path, failed attempt, retry delay, and command fallback                              |
| Evict cache and destroy                | Reason, provider, sandbox ID, and cleanup errors                                          |

Batch operations reject on the first failure. Their spans end at that point.
Transfers that already started can continue. Batch spans omit individual successful
file operations. Retry and fallback spans remain visible. Internal file spans
omit file contents. Command spans record byte counts instead of raw commands. Failed
commands include stdout and stderr after filtering, limited to 2,000 characters
each. The export filter also covers status messages and exception events.
Nonzero exit codes are command results and do not mark command spans as errors.
Timeouts, killed commands, and thrown execution errors still mark spans as errors.

Cache eviction keeps the remote sandbox. Its trace records the time of eviction.
Uncached cleanup checks the provider before creating a trace. Disabled sandboxing,
and Daytona cleanup through the proxy without a user ID, require no cleanup trace.
Cleanup between turns creates an internal operation trace with the same
`thread_id`. These sandbox lifecycle traces use the normal LangSmith settings.
They do not require `N8N_INSTANCE_AI_TRACE_INTERNAL`. Proxy deployments resolve
fresh trace configuration for cleanup. Cleanup requests carry the owner ID so
other processes can trace cleanup after the thread row is deleted. Timers create
detached traces even when they inherit an earlier turn context. Trace setup and
finalization each have a one-second deadline. Trace failures do not change
sandbox results or prevent cleanup. Operations still open when a turn closes
end with a cancelled status; their underlying work can finish independently.

Provider-side automatic stop and deletion are not reported. They require
provider notifications or polling.

## Workspace root

The n8n sandbox service and current Daytona snapshots use `/home/user/workspace`
as the workspace root, so the prompt is the same for both. A custom
`N8N_INSTANCE_AI_SANDBOX_IMAGE` gets the same root, because n8n builds the
workspace on top of it. These Daytona sandboxes still use
`/home/daytona/workspace`:

- Sandboxes created before this change, which a thread reconnects to.
- Sandboxes from a snapshot built before this change, including a pinned
  `N8N_INSTANCE_AI_SANDBOX_SNAPSHOT`.

The agent does not know about the Daytona path. When n8n first resolves the
root of one of these sandboxes, it creates `/home/user` (using passwordless
`sudo` when running as a non-root user). It then
links `/home/user/workspace` to `/home/daytona/workspace`. The prompt and shell
commands can then use `/home/user/workspace` on every sandbox. Tool output can
show the real path, so the workflow tools accept absolute paths under both
roots. If n8n cannot create the link, the tools use `/home/daytona/workspace`.

## Configuration

| Variable                                        | Default                   | Purpose                                                                       |
| ----------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| `N8N_INSTANCE_AI_SANDBOX_ENABLED`               | `false`                   | Enable the sandbox-backed workspace                                           |
| `N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED`        | `true`                    | Outbound network access from Assistant sandboxes on both runtimes             |
| `N8N_INSTANCE_AI_SANDBOX_PROVIDER`              | `n8n-sandbox`             | Select `n8n-sandbox` or `daytona`                                             |
| `N8N_SANDBOX_SERVICE_URL`                       | empty                     | n8n sandbox service URL                                                       |
| `N8N_SANDBOX_SERVICE_API_KEY`                   | empty                     | n8n sandbox service API key                                                   |
| `DAYTONA_API_URL`                               | empty                     | Daytona API URL                                                               |
| `DAYTONA_API_KEY`                               | empty                     | Daytona API key for direct mode                                               |
| `N8N_INSTANCE_AI_SANDBOX_IMAGE`                 | `daytonaio/sandbox:0.5.0` | Daytona base image                                                            |
| `N8N_INSTANCE_AI_SANDBOX_SNAPSHOT`              | empty                     | Daytona proxy snapshot override                                               |
| `N8N_INSTANCE_AI_SANDBOX_TIMEOUT`               | `300000`                  | Default command timeout in milliseconds                                       |
| `N8N_INSTANCE_AI_BUILDER_SANDBOX_TTL_MS`        | `900000`                  | In-process idle cache TTL; `0` disables eviction                              |
| `N8N_INSTANCE_AI_SANDBOX_NAME_PREFIX`           | empty                     | Prefix and label for Daytona names; at most 7 characters with egress off (5 on v1) |
| `N8N_INSTANCE_AI_SANDBOX_EPHEMERAL`             | `false`                   | Delete the sandbox once idle instead of stopping it                           |
| `N8N_INSTANCE_AI_SANDBOX_AUTO_STOP_MINUTES`     | `15`                      | Daytona idle time before stop; `0` disables auto-stop                         |
| `N8N_INSTANCE_AI_SANDBOX_AUTO_ARCHIVE_MINUTES`  | `60`                      | Daytona stopped time before archive; `0` uses its maximum                     |
| `N8N_INSTANCE_AI_SANDBOX_AUTO_DELETE_MINUTES`   | `10080`                   | Daytona stopped time before delete; negative disables and `0` deletes on stop |
| `N8N_INSTANCE_AI_DAYTONA_TOKEN_REFRESH_SKEW_MS` | `300000`                  | Proxy-token refresh skew                                                      |
| `N8N_INSTANCE_AI_SANDBOX_LINK_SDK`              | `false`                   | Install local workspace packages for development                              |

See [Configuration](configuration.md) for the complete environment reference.
