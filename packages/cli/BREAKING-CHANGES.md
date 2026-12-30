# n8n Breaking Changes

This list shows all the versions which include breaking changes and how to upgrade.

# Unreleased

## JSON Schema to Zod package

`jsonSchemaToZod` from `@n8n/json-schema-to-zod` now returns zod 4 schemas instead of `zod/v3` schemas.
Code that passes these schemas to a library that accepts only zod 3 schemas, such as `zodToJsonSchema` from `zod-to-json-schema`, no longer works.
To get a JSON Schema from the result, use `z.toJSONSchema` from `zod`.

## System tasks

n8n no longer reads `N8N_SCHEDULER_SYSTEM_TASKS_ENABLED`.
While the durable scheduler is enabled, internal maintenance jobs always run on it.
If you set this variable to `false` to keep these jobs on the in-process timers, they now run on the durable scheduler.
To keep the in-process timers, set `N8N_SCHEDULER_ENABLED=false`. This setting also moves schedules and poll triggers to the in-memory scheduler.
Give every instance the same `N8N_SCHEDULER_ENABLED` value.
If an instance that runs these jobs on in-process timers and an instance that runs them on the durable scheduler run at the same time, a job can run twice at the same time.
Remove `N8N_SCHEDULER_SYSTEM_TASKS_ENABLED` from your configuration.

If you downgrade to a version from 2.41.0 that is older than this version, make sure that the older version runs these jobs on the durable scheduler.
Set `N8N_SCHEDULER_SYSTEM_TASKS_ENABLED=true` and `N8N_SCHEDULER_ENABLED=true` on it.
`N8N_SCHEDULER_SYSTEM_TASKS_ENABLED` is `false` by default before 3.5.0. `N8N_SCHEDULER_ENABLED` is `false` by default before 2.45.0.
If the older version runs these jobs on in-process timers, it skips each job that this version stored, and these jobs stop.
To keep the in-process timers on the older version, stop all instances and delete the rows where `"ownerType" = 'system-task'` from `scheduled_job` before you start the older version.
On SQLite, run `PRAGMA foreign_keys = ON` first so the related rows in `scheduled_task` are deleted with them.
From this version, an instance on in-process timers does not skip the stored jobs.

This version removes the `n8n_system_task_provision_check_failures_total` metric.
It also removes the `provisioned_elsewhere` and `aborted` values of the `reason` label of `n8n_system_task_runs_skipped_total`.

## MongoDB nodes

The MongoDB, MongoDB Chat Memory, and MongoDB Atlas Vector Store nodes now use version 7.9.1 of the MongoDB Node.js driver.
This driver does not support MongoDB server 4.2 or earlier.
Connections to these servers fail with `MongoServerSelectionError`.
Upgrade your MongoDB server to version 4.4 or later before you upgrade n8n.
MongoDB 4.2 reached end of life in April 2023.

## Design system package

`@n8n/design-system` no longer exports components and composables that use Element Plus from its root entry.
Import them from `@n8n/design-system/legacy`.
This change applies to `N8nSelect`, `N8nOption`, `N8nLoading`, `N8nColorPicker`, `N8nDataTableServer`, `N8nNodeCreatorNode`, `useMessage`, and the `TableHeader`, `TableOptions`, and `MessageBoxConfirmResult` types.
The root entry declarations no longer load Element Plus types.

`@n8n/design-system` no longer exports `N8nNavigationDropdown`.
Use `N8nDropdownMenu` instead. It supports nested items with `children`.

## SAML

n8n now checks that each SAML response is for this instance.
The `Audience` must be the n8n Entity ID.
The `Destination` and the `Recipient` must be the n8n ACS URL.
If your identity provider has an old Entity ID or ACS URL for n8n, SAML sign-in fails with `ERR_AUDIENCE_MISMATCH` or `ERR_RECIPIENT_MISMATCH`.
Copy the Entity ID URL and the Redirect URL from the n8n SAML settings into your identity provider.
The identity provider metadata must contain a signing certificate.
Without one, SAML sign-in fails with `NO_SELECTED_CERTIFICATE`.
n8n accepts each SAML assertion only once.

## n8n Packages (preview)

The `/api/v1/n8n-packages/import` and `/api/v1/n8n-packages/import-selection` endpoints now keep the original Skill ID.
In each `skills` entry, `skillId` replaces `sourceSkillId` and `localId`.
Update API clients to read `skillId` in both successful responses and error responses that include completed Skill changes.

Package manifest requirements now use `usedBy: [{ "kind": "workflow", "id": "workflow-id" }]`.
The `usedByWorkflows` field is no longer supported.
Re-export packages after upgrading.
Regenerate existing Promotions snapshots.
Package import errors also use `usedBy` for resource consumers.
Update API clients to read each consumer's `kind` and `id`.

The package import API now uses `conflictPolicy` for both Agents and workflows.
Update API clients to send this field to `/api/v1/n8n-packages/import` and `/api/v1/n8n-packages/import-selection`.
Both endpoints reject the old `workflowConflictPolicy` field.
The ordinary import endpoint requires `conflictPolicy`.
The selection endpoint defaults it to `new-version`.
The ordinary import API also uses `idPolicy` and `publishingPolicy` for both Agents and workflows.
These fields replace `workflowIdPolicy`, `agentIdPolicy`, `workflowPublishingPolicy`, and `agentPublishingPolicy`.
The old fields are rejected.
The selection import API replaces `workflowIdPolicy` with `idPolicy`.
Only `source` is supported for `idPolicy`.
Selection imports retain their fixed `match-source` publication policy.

Use `--conflict-policy`, `--id-policy`, and `--publishing-policy` in the CLI.
The CLI rejects the old workflow-specific flag names, including their camelCase spellings.
Selection imports accept `--conflict-policy` and `--id-policy`.
There are no compatibility aliases or per-kind policy overrides.

Package imports now check the `workflow:activate` and `workflow:deactivate` API key scopes.
An import that publishes or republishes a workflow requires `workflow:activate`.
This includes a republish under the default `preserve-published-state` policy.
It also includes the fixed `match-source` policy of selection imports.
An import that unpublishes a workflow requires `workflow:deactivate`.
An import that archives a published workflow requires only `workflow:delete`.
If your pipeline imports packages that publish or unpublish workflows, add these scopes to its API key.

Package imports that create a missing credential now require the `credential:create` API key scope in both `create-stub` (default) and `create-with-values` modes.
If your pipeline imports packages with missing credentials, add this scope to its API key.

## Promotions (preview)

The 12 promotion scopes are now 8. Four setup scopes replace the old setup scopes:

| New scope | Replaces |
| --- | --- |
| `promotions:manageProviders` | `promotions:create`, `promotions:update`, `promotions:delete`, `promotions:discover` (for providers) |
| `promotions:readProviders` | `promotions:read`, `promotions:list` (for providers) |
| `promotions:manageEnvironments` | `promotions:create`, `promotions:update`, `promotions:delete`, `promotions:connect`, `promotions:manageProjects` (for environments) |
| `promotions:readEnvironments` | `promotions:read`, `promotions:list` (for environments) |

`promotions:promote`, `promotions:apply`, `promotions:readReviews` and `promotions:approveReviews` do not change.
An API key with an old scope gets 403 for that operation.
Edit the API key and select the new scopes.
There is no automatic conversion.

Promote and its CLI commands no longer need `variable:list` on the API key.
A key with only `promotions:promote` can preview and promote.
A key with only `promotions:apply` can preview, apply and continue.
The change details of a preview show variable values when the user's role can list variables.
The scopes of the API key no longer decide this.

The change preview endpoint `GET /api/v1/promotions/projects/{projectId}/changes/{direction}` no longer returns `changes`.
Read `resources` instead.
Each resource has a `type`, `id`, `change` and `selectable` field.
The `change` values are `added`, `modified`, `archived`, `deleted` and `unchanged`.
They replace the old `status` values.
A renamed resource has the change `modified` and a `previousName`.
A moved resource has the change `modified` and a `previousParentKey`.
The endpoint no longer accepts the `search`, `sort` and `order` query parameters.

The CLI `promotion-environment list-changes` command shows the changed resources of all types.
It no longer accepts `--search`, `--sort` and `--order`.
It needs an n8n instance with this change.

The selective promote endpoint `POST /api/v1/promotions/projects/{projectId}/promote` now returns a `status`.
`promoted` means that the push succeeded. Only this status has `counts` and `git`.
`preview-changed` means that nothing was pushed. It occurs only when the request sends `expectedPreviewRevision`.
The change preview now always returns `revision`, also for `promote`.

The Apply check now has `missingDependencies`.
The Apply previews return the check as `check`, and a `blocked` Apply result returns it too.
The list holds each credential, variable, sub-workflow and error workflow that the applied workflows use and that is not usable on this instance after the Apply.
An entry with `blocking: true` stops the Apply.
The Apply check no longer returns the conflict `unknown-owner`.
A missing credential without an owner project on the branch is now an entry in `missingDependencies`, with the group `outside-access`.
A missing credential in a project where you cannot create a credential is now only in `missingDependencies`, with the group `outside-access`. It is no longer in `missingBindings`.
Such an Apply still returns `blocked`.

A Promote or an Apply with missing dependencies now stops, returns the list and changes nothing.
To continue without them, send `confirmMissingDependencies: true` with the Promote or with the Apply Continue.
In the CLI, use `--confirm-missing-dependencies`.
The instance Promote now returns a `status`, as the selective Promote does.

A Promote or an Apply that stops before it changes anything no longer returns 200.
This applies to the instance and project endpoints for Promote, Apply and Apply Continue.

| `status` | HTTP status |
| --- | --- |
| `promoted`, `applied` | 200 |
| `preview-changed`, `source-changed` | 409 |
| `missing-dependencies`, `blocked` | 422 |

The error body has a `message` and a `meta`.
`meta.code` is `promotions-not-completed`, and `meta.result` is the result that the endpoint returned before with 200.
If a script reads `status` from the body of a stopped operation, read `meta.result.status` instead.
The previews and the Promote check still return 200.
The CLI keeps its output and its exit codes. Update the CLI before you upgrade the instance: an older CLI shows a generic error and exits with code 1.

A Promote no longer commits `n8n/manifest.json` to the promotion branch.
n8n now reads the package from the entity files on the branch.
The next Promote with changes removes an old `manifest.json` from the branch.
Apply ignores a `manifest.json` that is still on a branch.
An older n8n version cannot Apply a branch that a Promote of this version wrote, because it requires `manifest.json`.
Upgrade all instances that use the same promotion repository to this version, and upgrade the instances that Apply first.
If your scripts or CI checks read `manifest.json` on a promotion branch, change them to read the entity files in `n8n/`.
A plain package export still writes `manifest.json`.

# 3.0.0

### What changed?

The `N8N_PRE_EXECUTE_ERROR_CREATES_EXECUTION` environment variable was removed. A throw from `workflow.preExecute` never creates an execution record. n8n now ignores the variable.

### When is action necessary?

If you set `N8N_PRE_EXECUTE_ERROR_CREATES_EXECUTION=true` to keep the old persist-then-fail path. Remove the variable. A throw from `workflow.preExecute` never starts a run and does not count toward Insights or license usage.

### What changed?

The filesystem storage directory `~/.n8n/binaryData` is renamed to `~/.n8n/storage` on the first start.

### When is action necessary?

If you mount a volume at `~/.n8n/binaryData`, n8n does not start: mount it at `~/.n8n/storage` instead, or set `N8N_STORAGE_PATH` to the old path to keep it. If both directories exist, n8n does not start. Move the contents of `~/.n8n/binaryData` into `~/.n8n/storage`, remove `~/.n8n/binaryData`, then start n8n again.

### What changed?

n8n is no longer published to npm. The `n8n` package on npm stays at the last 2.x release and is marked as deprecated. Docker is the only supported way to run n8n. Use our one-line Docker install: https://docs.n8n.io/deploy/host-n8n

### When is action necessary?

If you run n8n from the npm package, move to Docker before you update. Use our one-line Docker install: https://docs.n8n.io/deploy/host-n8n. Copy your existing `~/.n8n` data directory into the data volume of the install, which n8n mounts at `/home/node/.n8n`. Connect to the same external database if you use one, and set `N8N_ENCRYPTION_KEY` to your current encryption key.

### What changed?

The `N8N_WORKFLOW_TAGS_DISABLED` environment variable was removed. Workflow tags are always enabled. n8n now ignores the variable.

### When is action necessary?

No action is required. Remove the variable from your configuration. Tag data was never deleted while the feature was disabled, so tags reappear in the UI and API after the upgrade.

### What changed?

The Execute Sub-workflow node no longer supports the "Local File" and "URL" sources. Executions of nodes that still use these sources fail with an error.

### When is action necessary?

If your workflows use an Execute Sub-workflow node with the "Local File" or "URL" source. Save the sub-workflow on the instance and use the "Database" source, or paste the workflow JSON into the "Define Below" source. The migration report on v2 lists every affected node.

### What changed?

n8n enforces a Content-Security-Policy on its own HTML pages. The policy was served as `Content-Security-Policy-Report-Only` before, which reported violations but blocked nothing. The enforced policy is `script-src <nonce> 'strict-dynamic' 'unsafe-eval'; object-src 'none'; base-uri 'none'`: only scripts that carry the response nonce run, `<object>` and `<embed>` are blocked, and a `<base>` tag cannot repoint relative URLs. `N8N_CONTENT_SECURITY_POLICY_REPORT_ONLY` no longer sends a header by default. Webhook and form pages keep their own sandbox policy and are not affected.

### When is action necessary?

If you inject your own scripts into n8n's pages. Test the instance before you update, because a script without the response nonce no longer runs. Set `N8N_CONTENT_SECURITY_POLICY` to `{}` to enforce nothing, or to your own policy. To try a policy before you enforce it, put it in `N8N_CONTENT_SECURITY_POLICY_REPORT_ONLY` instead.

### What changed?

Chat hub is off by default. `chat-hub` is no longer a default module, so the **Chat** section disappears from the navigation and the chat endpoints stop responding. Your chat sessions, agents, messages and tools stay in the database. Chat hub is deprecated and version 4.0 removes it.

### When is action necessary?

If your instance uses chat hub. Add `chat-hub` to `N8N_ENABLED_MODULES` to turn it on again for the 3.x line. n8n then prints a deprecation warning at startup. The migration report on v2 lists this change for every instance that uses chat hub.

### What changed?

The `$evaluateExpression()` helper was removed from the Code node. A Code node that calls it fails with the error `The function "$evaluateExpression" is not available in this context`. The helper is still available in expression fields.

### When is action necessary?

If your Code nodes call `$evaluateExpression()`. Evaluate the expression in a node field instead, for example in an Edit Fields (Set) node before the Code node, and read the result from the input item. Code nodes on a secure-mode task runner, the default since 2.0, already failed on this call.

# 2.0.0

### What changed?

The `npm` command is no longer available in the `n8nio/runners` image. Only `pnpm` is available for package management.

### When is action necessary?

If you are extending the `n8nio/runners` image and using `npm` to install dependencies. Replace any `npm install` commands with `pnpm install` in your Dockerfile or scripts.

# 1.122.0

### What changed?

The way to add third-party dependencies to the `n8nio/runners` image has changed. More details [here](https://docs.n8n.io/hosting/configuration/task-runners/#adding-extra-dependencies).

### When is action necessary?

If you are adding third-party dependencies to the `n8nio/runners` image using `package.json` and `extras.txt` and building the image yourself, please extend the image as instructed in the link above.

# 1.113.0

### What changed?

Support for bare repositories in Git Node was dropped in the cloud version of n8n due to security reasons. Also, an environment variable `N8N_GIT_NODE_DISABLE_BARE_REPOS` was added that allows self-hosted users to disable bare repositories as well.

### When is action necessary?

If you have workflows that use the Git Node and work with bare git repositories.

# 1.109.0

### What changed?

Webhook HTML responses were sandboxed to an iframe starting from 1.103.1 due to security. The sandboxing mechanism is now changed to use `Content-Security-Policy` header instead of an `iframe`. The security guarantees stay the same, but the mechanism is less breaking.

### When is action necessary?

If you have workflows that return HTML responses from `Webhook Trigger` node or `Respond to Webhook` node.

# 1.107.0

## What changed?

The CLI flag `--reinstallMissingPackages`, deprecated a year ago in version 1.154.0, has been removed.

### When is action necessary?

If you are using this flag, please switch to the environment variable `N8N_REINSTALL_MISSING_PACKAGES`.

## 1.103.0

### What changed?

We will no longer be allowing users to use `responseData` within the Webhook node since this is now sandboxed in an iframe, which may break workflows relying on browser APIs like `localStorage` and `fetch` from within custom code.

### When is action necessary?

If your workflow is using the Webhook node and uses JavaScript in `responseData` to make `fetch` calls or access `localStorage`, you may need to refactor it due to the new iframe sandboxing.

## 1.102.0

### What changed?

The `N8N_RUNNERS_ALLOW_PROTOTYPE_MUTATION` flag has been replaced with `N8N_RUNNERS_INSECURE_MODE`. The new flag
disables all task runner security measures and is intended as an escape hatch for users who value compatibility
with libraries like `puppeteer` at the cost of security.

### When is action necessary?

If you are using the `N8N_RUNNERS_ALLOW_PROTOTYPE_MUTATION` flag, or if you find that the task runner does not
currently support an external module that you rely on, then consider setting `N8N_RUNNERS_INSECURE_MODE=true`,
at your own risk.

## 1.98.0

### What changed?

The `last_activity` metric included as a part of route metrics has been changed to output a Unix time in seconds from
the previous timestamp label approach. The labeling approach could result in high cardinality within Prometheus and
thus result in poorer performance.

Stricter parameters for `iframe`, `video`, and `source` tags when using the Form node.

### When is action necessary?

If you've been ingesting route metrics from your n8n instance (version 1.81.0 and newer), you should analyze
how the `last_activity` metric has affected your Prometheus instance and potentially clean up the old data. Future
metrics will also be served in a different format, which needs to be taken into account.

If you are using `iframe`, `video`, or `source` tags with attributes beyond those listed [here](https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/Form/utils/utils.ts#L61-L71) or are using schemes which are neither `http` or `https`, you will need to update your node or workflow.

### What changed?

The minimum Node.js version required for n8n is now v20.

### When is action necessary?

If you're using n8n via npm or PM2 or if you're contributing to n8n.

### How to upgrade:

Update the Node.js version to v20 or above.

## 1.83.0

### What changed?

The Form nodes no longer allows `input` field types for custom HTML to prevent malicious javascript from being added.

### When is action necessary?

If you were previously using `input` in the custom HTML for a Form node.

## 1.82.1

### What changed?

The Form nodes no longer allows `input` field types for custom HTML to prevent malicious javascript from being added.

### When is action necessary?

If you were previously using `input` in the custom HTML for a Form node.

## 1.81.3

### What changed?

The Form nodes no longer allows `input` field types for custom HTML to prevent malicious javascript from being added.

### When is action necessary?

If you were previously using `input` in the custom HTML for a Form node.

## 1.65.0

### What changed?

Queue polling via the env var `QUEUE_RECOVERY_INTERVAL` has been removed.

### When is action necessary?

If you have set the env var `QUEUE_RECOVERY_INTERVAL`, so you can remove it as it no longer has any effect.

## 1.63.0

### What changed?

1. The worker server used to bind to IPv6 by default. It now binds to IPv4 by default.
2. The worker server's `/healthz` used to report healthy status based on database and Redis checks. It now reports healthy status regardless of database and Redis status, and the database and Redis checks are part of `/healthz/readiness`.

### When is action necessary?

1. If you experience a port conflict error when starting a worker server using its default port, set a different port for the worker server with `QUEUE_HEALTH_CHECK_PORT`.
2. If you are relying on database and Redis checks for worker health status, switch to checking `/healthz/readiness` instead of `/healthz`.

## 1.57.0

### What changed?

The `verbose` log level was merged into the `debug` log level.

### When is action necessary?

If you are setting the env var `N8N_LOG_LEVEL=verbose`, please update your log level to `N8N_LOG_LEVEL=debug`.

## 1.55.0

### What changed?

The `N8N_BLOCK_FILE_ACCESS_TO_N8N_FILES` environment variable now also blocks access to n8n's static cache directory at `~/.cache/n8n/public`.

### When is action necessary?

If you are writing to or reading from a file at n8n's static cache directory via a node, e.g. `Read/Write Files from Disk`, please update your node to use a different path.

## 1.52.0

### What changed?

Prometheus metrics enabled via `N8N_METRICS_INCLUDE_DEFAULT_METRICS` and `N8N_METRICS_INCLUDE_API_ENDPOINTS` were fixed to include the default `n8n_` prefix.

### When is action necessary?

If you are using Prometheus metrics from these categories and are using a non-empty prefix, please update those metrics to match their new prefixed names.

## 1.47.0

### What changed?

Calling `$(...).last()` (or `$(...).first()` or `$(...).all()` respectively) without arguments is returning the the last item (or first or all items) of the output that connects the two nodes. Before it was returning the item/items of the first output of that node.

### When is action necessary?

If you are using `$(...).last()` (or `$(...).first()` or `$(...)all()` respectively) without arguments for nodes that have multiple outputs (e.g. `If`, `Switch`, `Compare Datasets`, etc.) and you want it to default to the first output. In that case change it to `$(...).last(0)` (or `first` or `all` respectively).

This does not affect the Array functions `[].last()`, `[].first()`.

## 1.40.0

### What changed?

The default value for the `DB_POSTGRESDB_USER` environment variable was switched from `root` to `postgres`.

### When is action necessary?

If your Postgres connection is relying on the old default value `root` for the `DB_POSTGRESDB_USER` environment variable, you must now explicitly set `DB_POSTGRESDB_USER` to `root` in your environment.

## 1.37.0

### What changed?

The `--file` flag for the `execute` CLI command has been removed.

### When is action necessary?

If you have scripts relying on the `--file` flag for the `execute` CLI command, update them to first import the workflow and then execute it using the `--id` flag.

## 1.32.0

### What changed?

n8n auth cookie has `Secure` flag set by default now.

### When is action necessary?

If you are running n8n without HTTP**S** on a domain other than `localhost`, you need to either setup HTTPS, or you can disable the secure flag by setting the env variable `N8N_SECURE_COOKIE` to `false`.

## 1.27.0

### What changed?

The execution mode `own` was removed.
If `EXECUTIONS_PROCESS` is set to `main` or if `executions.process` in a config file is set to `main` n8n will print a warning, but start up normally.
If `EXECUTIONS_PROCESS` is set to `own` or if `executions.process` in a config file is set to `own` n8n will print an error message and refuse to start up.

### When is action necessary?

If you use `own` mode and need the isolation and performance gains, please consider using queue mode instead, otherwise switch to main mode by removing the environment variable or config field.
If you have the environment variable `EXECUTIONS_PROCESS` or the config field `executions.process` set, please remove them. The environment variable has no effect anymore and the configuration field will be removed in future releases, prevent n8n from starting if it is still set.

## 1.25.0

### What changed?

If the `N8N_ENCRYPTION_KEY` environment variable on a main instance does not match the `encryptionKey` in the config file, the main instance will not initialize. If the `N8N_ENCRYPTION_KEY` environment variable is missing on a worker, the worker will not initialize.

### When is action necessary?

If passing an `N8N_ENCRYPTION_KEY` environment variable to the main instance, make sure it matches the `encryptionKey` in the config file. If you are using workers, pass the `N8N_ENCRYPTION_KEY` environment variable to them.

## 1.24.0

### What changed?

The flag `N8N_CACHE_ENABLED` was removed. The cache is now always enabled.

Additionally, expressions in credentials now follow the paired item, so if you have multiple input items, n8n will try to pair the matching row to fill in the credential details.

In the Monday.com Node, due to API changes, the data structure of entries in `column_values` array has changed

### When is action necessary?

If you are using the flag `N8N_CACHE_ENABLED`, remove it from your settings.

In regards to credentials, if you use expression in credentials, you might want to revisit them. Previously, n8n would stick to the first item only, but now it will try to match the proper paired item.

If you are using the Monday.com node and refering to `column_values` property, check in table below if you are using any of the affected properties of its entries.

| Resource   | Operation           | Previous        | New                 |
| ---------- | ------------------- | --------------- | ------------------- |
| Board      | Get                 | owner           | owners              |
| Board      | Get All             | owner           | owners              |
| Board Item | Get                 | title           | column.title        |
| Board Item | Get All             | title           | column.title        |
| Board Item | Get By Column Value | title           | column.title        |
| Board Item | Get                 | additional_info | column.settings_str |
| Board Item | Get All             | additional_info | column.settings_str |
| Board Item | Get By Column Value | additional_info | column.settings_str |

\*column.settings_str is not a complete equivalent additional_info

## 1.22.0

### What changed?

Hash algorithm `ripemd160` is dropped from `.hash()` expressions.
`sha3` hash algorithm now returns a valid sha3-512 has, unlike the previous implementation that returned a `Keccak` hash instead.

### When is action necessary?

If you are using `.hash` helpers in expressions with hash algorithm `ripemd160`, you need to switch to one of the other supported algorithms.

## 1.15.0

### What changed?

Until now, in main mode, n8n used to deregister webhooks at shutdown and reregister them at startup. Queue mode and the flag `N8N_SKIP_WEBHOOK_DEREGISTRATION_SHUTDOWN` skipped webhook deregistration.

As from now, in both main and queue modes, n8n no longer deregisters webhooks at startup and shutdown, and the flag `N8N_SKIP_WEBHOOK_DEREGISTRATION_SHUTDOWN` is removed. n8n assumes that third-party services will retry unhandled webhook requests.

### When is action necessary?

If using the flag `N8N_SKIP_WEBHOOK_DEREGISTRATION_SHUTDOWN`, note that it no longer has effect and can be removed from your settings.

## 1.9.0

### What changed?

In nodes, `this.helpers.getBinaryStream()` is now async.

### When is action necessary?

If your node uses `this.helpers.getBinaryStream()`, add `await` when calling it.

Example:

```typescript
const binaryStream = this.helpers.getBinaryStream(id); // until 1.9.0
const binaryStream = await this.helpers.getBinaryStream(id); // since 1.9.0
```

### What changed?

The env vars `N8N_BINARY_DATA_TTL` and `EXECUTIONS_DATA_PRUNE_TIMEOUT` no longer have any effect and can be safely removed. Instead of relying on a TTL system for binary data, n8n currently cleans up binary data together with executions during pruning.

### When is action necessary?

If using these flags, remove them from your settings and be mindful of the new behavior.

## 1.6.0

### What changed?

The env var `N8N_PERSISTED_BINARY_DATA_TTL` no longer has any effect and can be removed. This legacy flag was originally introduced to support ephemeral executions (see [details](https://github.com/n8n-io/n8n/pull/7046)), which are no longer supported.

### When is action necessary?

If using this flag, remove it from your settings.

## 1.5.0

### What changed?

In the Code node, `console.log` does not output to stdout by default.

### When is action necessary?

If you were relying on `console.log` for non-manual executions of a Code node, you need to set the env variable `CODE_ENABLE_STDOUT` to `true` to send Code node logs to process's stdout.

## 1.2.0

### What changed?

For the Linear node, priority in issue creation is `4` (previously incorrectly `3`) for `Low`.

### When is action necessary?

If you were using `Low`, you were setting a priority of `Normal`, so please double check you are setting the priority you intend.

## 1.0.0

### What changed?

The minimum Node.js version required for n8n is now v18.

### When is action necessary?

If you're using n8n via npm or PM2 or if you're contributing to n8n.

### How to upgrade:

Update the Node.js version to v18 or above.

## 0.234.0

### What changed?

This release introduces two irreversible changes:

- The n8n database will use strings instead of numeric values to identify workflows and credentials
- Execution data is split into a separate database table

### When is action necessary?

It will not be possible to read a n8n@0.234.0 database with older versions of n8n, so we recommend that you take a full backup before migrating.

## 0.232.0

### What changed?

Due to Node.js/OpenSSL upgrade, the following crypto algorithms are not supported anymore.

- RSA-MD4
- RSA-MDC2
- md4
- md4WithRSAEncryption
- mdc2
- mdc2WithRSA

### When is action necessary?

If you're using any of the above mentioned crypto algorithms in Crypto node in any of your workflows, then please update the algorithm property in the node to one of the supported values.

### What changed?

The `LoneScale List` node has been renamed to `LoneScale`.

### When is action necessary?

If you have used the `LoneScale List` node in any of your workflows.

### How to upgrade:

Update any workflows using `LoneScale List` to use the updated node.

## 0.226.0

### What changed?

The `extractDomain` and `isDomain` are now also matching localhost, domains without protocol and domains with query parameters.
The `extractUrl` and `isUrl` are additionally also matching localhost and domains with query parameters.

### When is action necessary?

If you're using the `extractDomain` or `isDomain` functions and expect them to not match localhost, domains without protocol and domains with query parameters.

## 0.223.0

### What changed?

The minimum Node.js version required for n8n is now v16.

### When is action necessary?

If you're using n8n via npm or PM2 or if you're contributing to n8n.

### How to upgrade:

Update the Node.js version to v16 or above.

## 0.214.0

### What changed?

Invalid Luxon datetimes no longer resolve to `null`. Now they throw the error `invalid DateTime`.

### When is action necessary?

If you are relying on the above behavior, review your workflow to ensure you handle invalid Luxon datetimes.

## 0.202.0

### What changed?

Switched from NPM to PNPM for development.

### When is action necessary?

If you are contributing to n8n.

### How to upgrade:

Make sure that your local development setup is up to date with the latest [Contribution Guide](../../CONTRIBUTING.md).

## 0.198.0

### What changed?

The Merge node list of operations was rearranged.

### When is action necessary?

If you are using the overhauled Merge node and 'Merge By Fields', 'Merge By Position' or 'Multiplex' operation.

### How to upgrade:

Go to the workflows that use the Merge node, select 'Combine' operation and then choose an option from 'Combination Mode' that matches an operation that was previously used. If you want to continue even on error, you can set "Continue on Fail" to true.

## 0.171.0

### What changed?

The GraphQL node now errors when the response includes an error.

### When is action necessary?

If you are using the GraphQL node.

### How to upgrade:

Go to the workflows that use the GraphQL node and adjust them to the new behavior. If you want to continue even on error, you can set "Continue on Fail" to true.

## 0.165.0

### What changed?

The Hive node now correctly rejects invalid SSL certificates when the "Ignore SSL Issues" option is set to False.

### When is action necessary?

If you are using a self signed certificate with The Hive.

### How to upgrade:

Go to the credentials for The Hive, Enable the "Ignore SSL Issues" option.

## 0.139.0

### What changed?

For the HubSpot Trigger node, the authentication process has changed to OAuth2.

### When is action necessary?

If you are using the Hubspot Trigger.

### How to upgrade:

Create an app in HubSpot, use the Client ID, Client Secret, App ID, and the Developer Key, and complete the OAuth2 flow.

## 0.135.0

### What changed?

The in-node core methods for credentials and binary data have changed.

### When is action necessary?

If you are using custom n8n nodes.

### How to upgrade:

1. The method `this.getCredentials(myNodeCredentials)` is now async. So `await` has to be added in front of it.

Example:

```typescript
// Before 0.135.0:
const credentials = this.getCredentials(credentialTypeName);

// From 0.135.0:
const credentials = await this.getCredentials(myNodeCredentials);
```

2. Binary data should not get accessed directly anymore, instead the method `await this.helpers.getBinaryDataBuffer(itemIndex, binaryPropertyName)` has to be used.

Example:

```typescript
const items = this.getInputData();

for (const i = 0; i < items.length; i++) {
	const item = items[i].binary as IBinaryKeyData;
	const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i);
	const binaryData = item[binaryPropertyName] as IBinaryData;
	// Before 0.135.0:
	const binaryDataBuffer = Buffer.from(binaryData.data, BINARY_ENCODING);
	// From 0.135.0:
	const binaryDataBuffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
}
```

## 0.131.0

### What changed?

For the Pipedrive regular node, the `deal:create` operation now requires an organization ID or person ID, in line with upcoming changes to the Pipedrive API.

### When is action necessary?

If you are using the `deal:create` operation in the Pipedrive regular node, set an organization ID or a person ID.

## 0.130.0

### What changed?

For the Taiga regular and trigger nodes, the server and cloud credentials types are now unified into a single credentials type and the `version` param has been removed. Also, the `issue:create` operation now automatically loads the tags as `multiOptions`.

### When is action necessary?

If you are using the Taiga nodes, reconnect the credentials. If you are using tags in the `issue:create` operation, reselect them.

## 0.127.0

### What changed?

For the Zoho node, the `lead:create` operation now requires a "Company" parameter, the parameter "Address" is now inside "Additional Options", and the parameters "Title" and "Is Duplicate Record" were removed. Also, the `lead:delete` operation now returns only the `id` of the deleted lead.

### When is action necessary?

If you are using `lead:create` with "Company" or "Address", reset the parameters; for the other two parameters, no action needed. If you are using the response from `lead:delete`, reselect the `id` key.

## 0.118.0

### What changed?

The minimum Node.js version required for n8n is now v14.

### When is action necessary?

If you're using n8n via npm or PM2 or if you're contributing to n8n.

### How to upgrade:

Update the Node.js version to v14 or above.

---

### What changed?

In the Postgres, CrateDB, QuestDB and TimescaleDB nodes the `Execute Query` operation returns the result from all queries executed instead of just one of the results.

### When is action necessary?

If you use any of the above mentioned nodes with the `Execute Query` operation and the result is relevant to you, you are encouraged to revisit your logic. The node output may now contain more information than before. This change was made so that the behavior is more consistent across n8n where input with multiple rows should yield results acccording all input data instead of only one. Please note: n8n was already running multiple queries based on input. Only the output was changed.

## 0.117.0

### What changed?

Removed the "Activation Trigger" node. This node was replaced by two other nodes.

The "Activation Trigger" node was added on version 0.113.0 but was not fully compliant to UX, so we decided to refactor and change it ASAP so it affects the least possible users.

The new nodes are "n8n Trigger" and "Workflow Trigger". Behavior-wise, the nodes do the same, we just split the functionality to make it more intuitive to users.

### When is action necessary?

If you use the "Activation Trigger" in any of your workflows, please replace it by the new nodes.

### How to upgrade:

Remove the previous node and add the new ones according to your workflows.

---

Changed the behavior for nodes that use Postgres Wire Protocol: Postgres, QuestDB, CrateDB and TimescaleDB.

All nodes have been standardized and now follow the same patterns. Behavior will be the same for most cases, but new added functionality can now be explored.

You can now also inform how you would like n8n to execute queries. Default mode is `Multiple queries` which translates to previous behavior, but you can now run them `Independently` or `Transaction`. Also, `Continue on Fail` now plays a major role for the new modes.

The node output for `insert` operations now rely on the new parameter `Return fields`, just like `update` operations did previously.

### When is action necessary?

If you rely on the output returned by `insert` operations for any of the mentioned nodes, we recommend you review your workflows.

By default, all `insert` operations will have `Return fields: *` as the default, setting, returning all information inserted.

Previously, the node would return all information it received, without taking into account what actually happened in the database.

## 0.113.0

### What changed?

In the Dropbox node, both credential types (Access Token & OAuth2) have a new parameter called "APP Access Type".

### When is action necessary?

If you are using a Dropbox APP with permission type, "App Folder".

### How to upgrade:

Open your Dropbox node's credentials and set the "APP Access Type" parameter to "App Folder".

## 0.111.0

### What changed?

In the Dropbox node, now all operations are performed relative to the user's root directory.

### When is action necessary?

If you are using any resource/operation with OAuth2 authentication.

If you are using the `folder:list` operation with the parameter `Folder Path` empty (root path) and have a Team Space in your Dropbox account.

### How to upgrade:

Open the Dropbox node, go to the OAuth2 credential you are using and reconnect it again.

Also, if you are using the `folder:list` operation, make sure your logic is taking into account the team folders in the response.

## 0.105.0

### What changed?

In the Hubspot Trigger, now multiple events can be provided and the field `App ID` was so moved to the credentials.

### When is action necessary?

If you are using the Hubspot Trigger node.

### How to upgrade:

Open the Hubspot Trigger and set the events again. Also open the credentials `Hubspot Developer API` and set your APP ID.

## 0.104.0

### What changed?

Support for MongoDB as a database for n8n has been dropped as MongoDB had problems saving large amounts of data in a document, among other issues.

### When is action necessary?

If you have been using MongoDB as a database for n8n. Please note that this is not related to the MongoDB node.

### How to upgrade:

Before upgrading, you can [export](https://docs.n8n.io/hosting/cli-commands/#export-workflows-and-credentials) all your credentials and workflows using the CLI.

```
n8n export:workflow --backup --output=backups/latest/
n8n export:credentials --backup --output=backups/latest/
```

You can then change the database to one of the supported databases mentioned [here](https://docs.n8n.io/hosting/configuration/supported-databases-settings). Finally, you can upgrade n8n and [import](https://docs.n8n.io/hosting/cli-commands/#import-workflows-and-credentials) all your credentials and workflows back into n8n.

```
n8n import:workflow --separate --input=backups/latest/
n8n import:credentials --separate --input=backups/latest/
```

## 0.102.0

### What changed?

- The `As User` property and the `User Name` field got combined and renamed to `Send as User`. It also got moved under “Add Options”.
- The `Ephemeral` property got removed. To send an ephemeral message, you have to select the "Post (Ephemeral)" operation.

### When is action necessary?

If you are using the following fields or properties in the Slack node:

- As User
- Ephemeral
- User Name

### How to upgrade:

Open the Slack node and set them again to the appropriate values.

---

### What changed?

If you have a question in Typeform that uses a previously answered question as part of its text, the question text would look like this in the Typeform Trigger node:

`You have chosen {{field:23234242}} as your answer. Is this correct?`

Those curly braces broke the expression editor. The change makes it now display like this:

`You have chosen [field:23234242] as your answer. Is this correct?`

### When is action necessary?

If you are using the Typeform Trigger node with questions using the [Recall information](https://help.typeform.com/hc/en-us/articles/360050447072-What-is-Recall-information-) feature.

### How to upgrade:

In workflows using the Typeform Trigger node, nodes that reference such key names (questions that use a previously answered question as part of its text) will need to be updated.

## 0.95.0

### What changed?

In the Harvest Node, we moved the account field from the credentials to the node parameters. This will allow you to work witn multiples accounts without having to create multiples credentials.

### When is action necessary?

If you are using the Harvest Node.

### How to upgrade:

Open the node set the parameter `Account ID`.

## 0.94.0

### What changed?

In the Segment Node, we have changed how the properties 'traits' and 'properties' are defined. Now, key/value pairs can be provided, allowing you to send customs traits/properties.

### When is action necessary?

When the properties 'traits' or 'properties' are set, and one of the following resources/operations is used:

| Resource | Operation |
| -------- | --------- |
| Identify | Create    |
| Track    | Event     |
| Track    | Page      |
| Group    | Add       |

### How to upgrade:

Open the affected resource/operation and set the parameters 'traits' or 'properties' again.

## 0.93.0

### What changed?

Change in naming of the Authentication field for the Pipedrive Trigger node.

### When is action necessary?

If you had set "Basic Auth" for the "Authentication" field in the node.

### How to upgrade:

The "Authentication" field has been renamed to "Incoming Authentication". Please set the parameter “Incoming Authentication” to “Basic Auth” to activate it again.

## 0.90.0

### What changed?

Node.js version 12.9 or newer is required to run n8n.

### When is action necessary?

If you are running Node.js version older than 12.9.

### How to upgrade:

You can find download and install the latest version of Node.js from [here](https://nodejs.org/en/download/).

## 0.87.0

### What changed?

The link.fish node got removed because the service is shutting down.

### When is action necessary?

If you are are actively using the link.fish node.

### How to upgrade:

Unfortunately, that's not possible. We'd recommend you to look for an alternative service.

## 0.83.0

### What changed?

In the Active Campaign Node, we have changed how the `getAll` operation works with various resources for the sake of consistency. To achieve this, a new parameter called 'Simple' has been added.

### When is action necessary?

When one of the following resources/operations is used:

| Resource                  | Operation |
| ------------------------- | --------- |
| Deal                      | Get All   |
| Connector                 | Get All   |
| E-commerce Order          | Get All   |
| E-commerce Customer       | Get All   |
| E-commerce Order Products | Get All   |

### How to upgrade:

Open the affected resource/operation and set the parameter `Simple` to false.

## 0.79.0

### What changed?

We have renamed the operations in the Todoist Node for consistency with the codebase. We also deleted the `close_match` and `delete_match` operations as these can be accomplished using the following operations: `getAll`, `close`, and `delete`.

### When is action necessary?

When one of the following operations is used:

- close_by
- close_match
- delete_id
- delete_match

### How to upgrade:

After upgrading, open all workflows which contain the Todoist Node. Set the corresponding operation, and then save the workflow.

If the operations `close_match` or `delete_match` are used, recreate them using the operations: `getAll`, `delete`, and `close`.

## 0.69.0

### What changed?

We have simplified how attachments are handled by the Twitter node. Rather than clicking on `Add Attachments` and having to specify the `Catergory`, you can now add attachments by just clicking on `Add Field` and selecting `Attachments`. There's no longer an option to specify the type of attachment you are adding.

### When is action necessary?

If you have used the Attachments option in your Twitter nodes.

### How to upgrade:

You'll need to re-create the attachments for the Twitter node.

## 0.68.0

### What changed?

To make it easier to use the data which the Slack-Node outputs we no longer return the whole
object the Slack-API returns if the only other property is `"ok": true`. In this case it returns
now directly the data under "channel".

### When is action necessary?

When you currently use the Slack-Node with Operations Channel -> Create and you use
any of the data the node outputs.

### How to upgrade:

All values that get referenced which were before under the property "channel" are now on the main level.
This means that these expressions have to get adjusted.

Meaning if the expression used before was:

```
{{ $node["Slack"].data["channel"]["id"] }}
```

it has to get changed to:

```
{{ $node["Slack"].data["id"] }}
```

## 0.67.0

### What changed?

The names of the following nodes were not set correctly and got fixed:

- AMQP Sender
- Bitbucket-Trigger
- Coda
- Eventbrite-Trigger
- Flow
- Flow-Trigger
- Gumroad-Trigger
- Jira
- Mailchimp-Trigger
- PayPal Trigger
- Read PDF
- Rocketchat
- Shopify
- Shopify-Trigger
- Stripe-Trigger
- Toggl-Trigger

### When is action necessary?

If any of the nodes mentioned above, are used in any of your workflows.

### How to upgrade:

For the nodes mentioned above, you'll need to give them access to the credentials again by opening the credentials and moving them from "No Access" to "Access". After you've done that, there are two ways to upgrade the workflows and to make them work in the new version:

**Simple**

- Note down the settings of the nodes before upgrading
- After upgrading, delete the nodes mentioned above from your workflow, and recreate them

**Advanced**

After upgrading, select the whole workflow in the editor, copy it, and paste it into a text editor. In the JSON, change the node types manually by replacing the values for "type" as follows:

- "n8n-nodes-base.amqpSender" -> "n8n-nodes-base.amqp"
- "n8n-nodes-base.bitbucket" -> "n8n-nodes-base.bitbucketTrigger"
- "n8n-nodes-base.Coda" -> "n8n-nodes-base.coda"
- "n8n-nodes-base.eventbrite" -> "n8n-nodes-base.eventbriteTrigger"
- "n8n-nodes-base.Flow" -> "n8n-nodes-base.flow"
- "n8n-nodes-base.flow" -> "n8n-nodes-base.flowTrigger"
- "n8n-nodes-base.gumroad" -> "n8n-nodes-base.gumroadTrigger"
- "n8n-nodes-base.Jira Software Cloud" -> "n8n-nodes-base.jira"
- "n8n-nodes-base.Mailchimp" -> "n8n-nodes-base.mailchimpTrigger"
- "n8n-nodes-base.PayPal" -> "n8n-nodes-base.payPalTrigger"
- "n8n-nodes-base.Read PDF" -> "n8n-nodes-base.readPDF"
- "n8n-nodes-base.Rocketchat" -> "n8n-nodes-base.rocketchat"
- "n8n-nodes-base.shopify" -> "n8n-nodes-base.shopifyTrigger"
- "n8n-nodes-base.shopifyNode" -> "n8n-nodes-base.shopify"
- "n8n-nodes-base.stripe" -> "n8n-nodes-base.stripeTrigger"
- "n8n-nodes-base.toggl" -> "n8n-nodes-base.togglTrigger"

Then delete all existing nodes, and then paste the changed JSON directly into n8n. It should then recreate all the nodes and connections again, this time with working nodes.

## 0.62.0

### What changed?

The function "evaluateExpression(...)" got renamed to "$evaluateExpression()"
in Function and FunctionItem Nodes to simplify code and to normalize function
names.

### When is action necessary?

If "evaluateExpression(...)" gets used in any Function or FunctionItem Node.

### How to upgrade:

Simply replace the "evaluateExpression(...)" with "$evaluateExpression(...)".

## 0.52.0

### What changed?

To make sure that all nodes work similarly, to allow to easily use the value
from other parts of the workflow and to be able to construct the source-date
manually in an expression, the node had to be changed. Instead of getting the
source-date directly from the flow the value has now to be manually set via
an expression.

### When is action necessary?

If you currently use "Date & Time"-Nodes.

### How to upgrade:

Open the "Date & Time"-Nodes and reference the date that should be converted
via an expression. Also, set the "Property Name" to the name of the property the
converted date should be set on.

## 0.37.0

### What changed?

To make it possible to support also Rocketchat on-premise the credentials had to be changed.
The `subdomain` parameter had to get renamed to `domain`.

### When is action necessary?

When you currently use the Rocketchat-Node.

### How to upgrade:

Open the Rocketchat credentials and fill the parameter `domain`. If you had previously the
subdomain "example" set you have to set now "https://example.rocket.chat".

## 0.19.0

### What changed?

The node "Read File From Url" got removed as its functionality got added to
"HTTP Request" node where it belongs.

### When is action necessary?

If the "Read File From Url" node gets used in any workflow.

### How to upgrade:

After upgrading open all workflows which contain a "Read File From Url" node.
They will have a "?" as icon as they are not known anymore. Create a new
"HTTP Request" node to replace the old one and add the same URL as the previous
node had (in case you do not know it anymore you can select the old node, copy
it and paste it in a text-editor, it will display all the data the node
contained). Then set the "Response Format" to "File". Everything will then
function again like before.

---

### What changed?

When "HTTP Request" property "Response Format" was set to "String" it did save
the data by default in the property "response". In the new version that can now
be configured. The default value got also changed from "response" to "data" to
match other nodes with similar functionality.

### When is action necessary?

When "HTTP Request" nodes get used which have "Response Format" set to "String".

### How to upgrade:

After upgrading open all workflows which contain the concerning Nodes and set
"Binary Property" to "response".

## 0.18.0

### What changed?

Because of a typo very often `reponse` instead of `response` got used in code. So also on the Webhook-Node. Its parameter `reponseMode` had to be renamed to correct spelling `responseMode`.

### When is action necessary?

When Webhook-Nodes get used which have "Response Mode" set to "Last Node".

### How to upgrade:

After upgrading open all workflows which contain the concerning Webhook-Nodes and set "Response Mode" again manually to "Last Node".

---

### What changed?

Because the CLI library n8n used was not maintained anymore and included
packages with security vulnerabilities we had to switch to a different one.

### When is action necessary?

When you currently start n8n in your setup directly via its JavaScript file.
For example like this:

```
/usr/local/bin/node ./dist/index.js start
```

### How to upgrade:

Change the path to its new location:

```
/usr/local/bin/node bin/n8n start
```
