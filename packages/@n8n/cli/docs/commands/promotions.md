# promotions

Move projects between n8n instances through a Git repository. One instance
**promotes** its projects to a branch. Another instance **applies** that branch
to itself.

Each promotion environment connects a Git provider, a repository, and a branch.
Use `promotion-provider` to manage Git credentials and `promotion-environment`
to set up each direction. The instance can have one default environment per
direction. A project can override either default with its own environment.

### Access

You need a license for Promotions. Your API key needs the scope for each action.

| Scope | Action |
|-------|--------|
| `promotions:manageProviders` | Create, update, and delete providers. List GitLab repositories and branches. |
| `promotions:readProviders` | List providers and get provider details. |
| `promotions:manageEnvironments` | Create, update, delete, connect, and disconnect environments. Link projects and manage promotion settings. |
| `promotions:readEnvironments` | List environments, get details, and list linked or missing projects. |
| `promotions:promote` | Preview changes and push them to Git. |
| `promotions:apply` | Preview changes, apply them, and continue a blocked import. |
| `promotions:readReviews` | List and read promotion reviews in your Inbox. |

Your role determines which projects you can access. Project admins and
editors can promote, apply, and read reviews for their projects. Custom roles
need the corresponding permissions. Applying changes also requires permission
to create or update the affected workflows and folders.

Only instance owners and admins can promote or apply across the instance,
create missing projects, and see reviews without a project.

Promotion previews show variable values only if your role can list variables.
Apply previews show values from the branch and only the local values you can read.

## Setup example: Git over SSH

```bash
# 1. Create a provider. An SSH provider returns a public key.
#    Note the `id` in the response. Step 3 needs it as `providerId`.
echo '{"name":"GitHub","type":"git","auth":{"authType":"ssh-key","keyType":"ed25519"}}' \
  | n8n-cli promotion-provider create --stdin

# 2. Add that public key to the repository as a deploy key.

# 3. Create an environment for each direction you want to use.
cat promote.json | n8n-cli promotion-environment create --stdin
cat apply.json | n8n-cli promotion-environment create --stdin

# 4. Promote from this instance, or apply to it.
n8n-cli promotion-environment promote env-1 --message="Promote team projects"
n8n-cli promotion-environment apply env-2
```

`promote.json` and `apply.json` for step 3:

```json
{
  "name": "Production",
  "scope": "instance",
  "providerId": "prov-1",
  "remote": { "schemaVersion": 1, "remoteUrl": "git@github.com:acme/flows.git" },
  "direction": "promote",
  "settings": { "schemaVersion": 1, "baseBranchName": "main", "createBranchOnPromotion": false }
}
```

```json
{
  "name": "Production",
  "scope": "instance",
  "providerId": "prov-1",
  "remote": { "schemaVersion": 1, "remoteUrl": "git@github.com:acme/flows.git" },
  "direction": "apply",
  "settings": { "schemaVersion": 1, "branchName": "main" }
}
```

## Setup example: GitLab

A GitLab provider lists the repositories and branches that its token can
access. Use these lists to fill in the environment JSON, so you do not have to
type the remote URL or the branch names.

```bash
# 1. Create a GitLab provider. Keep the token in a file, not on the command line.
PROVIDER_ID=$(n8n-cli promotion-provider create --file=gitlab-provider.json --format=id-only)

# 2. Find the repository. Note its `remoteUrl` and `fullPath`.
n8n-cli promotion-provider list-repositories "$PROVIDER_ID" --search=flows --json

# 3. List the branches of that repository. The default branch has `isDefault: true`.
n8n-cli promotion-provider list-branches "$PROVIDER_ID" acme/flows --json

# 4. Create an environment for each direction. Use the `remoteUrl` from step 2
#    and a branch name from step 3. Then promote and apply as in the SSH
#    example.
n8n-cli promotion-environment create --file=promote.json
```

Steps 2 and 3 use `--json` because the table shortens values longer than 60
characters and adds `...`. A remote URL in a nested GitLab group is often
longer. JSON output shows the full values, so copy them from there.

`gitlab-provider.json` for step 1:

```json
{
  "name": "GitLab",
  "type": "gitlab",
  "config": { "schemaVersion": 1, "baseUrl": "https://gitlab.example.com" },
  "auth": { "authType": "token", "password": "<GitLab access token>" }
}
```

Give the token the `api` and `write_repository` scopes. The `api` scope is
required to open merge requests. Give the token user the Developer role or
higher. Protected branches can require the Maintainer role to push. Approve in
n8n merges the merge request, so the token user needs the Maintainer role, or
permission to merge, on the base branch.

## `promotion-provider create`

Read the provider JSON from a file or stdin to keep secrets off the command line.

```bash
# SSH. n8n generates the key pair and returns the public key.
echo '{"name":"GitHub","type":"git","auth":{"authType":"ssh-key","keyType":"ed25519"}}' \
  | n8n-cli promotion-provider create --stdin

# HTTP(S). For `git`, `token` means a username and a password, not a Git host API token.
n8n-cli promotion-provider create --file=provider.json

# GitLab. `token` is a GitLab access token.
n8n-cli promotion-provider create --file=gitlab-provider.json
```

| Field | Description |
|-------|-------------|
| `name` | Display name. |
| `type` | `git` for any Git remote. `gitlab` for a GitLab instance. |
| `config.baseUrl` | For `gitlab`: required. The GitLab URL, for example `https://gitlab.example.com`. Set `config.schemaVersion` to `1`. A `git` provider does not take a `config`. |
| `auth.authType` | `ssh-key` or `token` for `git`. Only `token` for `gitlab`. |
| `auth.keyType` | For `ssh-key`: `ed25519` (default) or `rsa`. |
| `auth.username`, `auth.password` | For `git` with `token`: the HTTP(S) credentials. Both are required. |
| `auth.password` | For `gitlab`: the GitLab access token. n8n ignores `auth.username` and uses `n8n` as the Git username. |

The response holds the provider fields at the top level, with `publicKey` beside
them. `publicKey` is `null` for a `token` provider. Add an SSH public key to the
remote as a deploy key.

Capture the new ID for the environment you create next:

```bash
# Just the ID.
PROVIDER_ID=$(n8n-cli promotion-provider create --file=provider.json --format=id-only)

# Or keep the whole response and read both values from it.
n8n-cli promotion-provider create --file=provider.json --json > provider-out.json
jq -r '.id' provider-out.json
jq -r '.publicKey' provider-out.json
```

## `promotion-provider list` / `get` / `update` / `delete`

```bash
n8n-cli promotion-provider list
n8n-cli promotion-provider list --limit=10
n8n-cli promotion-provider get prov-1
echo '{"name":"GitHub (deploy)"}' | n8n-cli promotion-provider update prov-1 --stdin
n8n-cli promotion-provider delete prov-1
```

`list` leaves out the public key. Read it with `get`.

`update` takes `name`, `auth`, or both. Sending `auth` replaces the credentials
of every environment that uses the provider. The authentication method cannot
change. For `ssh-key`, leave out `keyType` to keep the current algorithm when
you rotate the key.

`delete` fails while an environment still uses the provider.

## `promotion-provider list-repositories` / `list-branches`

Browse GitLab repositories and branches before creating an environment.

```bash
n8n-cli promotion-provider list-repositories prov-1
n8n-cli promotion-provider list-repositories prov-1 --search=flows --limit=10
n8n-cli promotion-provider list-branches prov-1 acme/flows
n8n-cli promotion-provider list-branches prov-1 acme/flows --search=release
```

| Flag | Description |
|------|-------------|
| `--search` | Match a repository name or namespace, or a branch name. |
| `--limit` | Maximum number of results. Without it, the CLI reads every page. |

`list-repositories` shows `id`, `name`, `fullPath`, `remoteUrl`, and
`defaultBranch`. It lists the repositories where the token has at least the
Developer role. Use `remoteUrl` as `remote.remoteUrl` of an environment.
`defaultBranch` is `null` (`-` in the table) for a repository without commits.

The table shortens values longer than 60 characters and adds `...`. Use
`--json` to see the full `fullPath` and `remoteUrl` values before you copy them.

`list-branches` shows `name` and `isDefault`. Give the repository as one of
these values. Do not URL-encode it.

- The `fullPath` from `list-repositories`, for example `acme/flows`.
- The `id` from `list-repositories`.
- The `remote.repositoryPath` of a GitLab environment.

```bash
REPOSITORY=$(n8n-cli promotion-environment get env-1 --json | jq -r '.remote.repositoryPath')
n8n-cli promotion-provider list-branches prov-1 "$REPOSITORY"
```

`--format=id-only` prints the repository IDs or the branch names.

Both commands require a GitLab provider and `promotions:manageProviders`.

## `promotion-environment create`

Use JSON to configure one direction on an existing provider.

```bash
n8n-cli promotion-environment create --file=promote.json
```

| Field | Description |
|-------|-------------|
| `name` | Display name. |
| `scope` | `instance` covers the whole instance. `projects` covers the linked projects. The instance can have one environment for each direction. |
| `providerId` | Instance environments can share a provider. Each project environment needs its own. |
| `remote.remoteUrl` | The SSH or HTTP(S) remote URL. Do not put credentials in the URL. For `gitlab`, use a `remoteUrl` from `promotion-provider list-repositories`. |
| `direction` | `promote` pushes to Git. `apply` imports from Git. |
| `settings.branchName` | For `apply`: the branch to import from. |
| `settings.baseBranchName` | For `promote`: the branch to push to. |
| `settings.createBranchOnPromotion` | Required for `promote`. Set to `true` to open a GitLab merge request on a new branch. [Review settings](#promotion-settings-get--update) take precedence. Generic Git ignores this setting and warns if it is `true`. |

## `promotion-environment list` / `get` / `update` / `delete`

```bash
n8n-cli promotion-environment list
n8n-cli promotion-environment list --scope=instance --direction=promote
n8n-cli promotion-environment list --provider=prov-1
n8n-cli promotion-environment get env-1
echo '{"name":"Production (EU)"}' | n8n-cli promotion-environment update env-1 --stdin
n8n-cli promotion-environment delete env-1
```

| Flag | Description |
|------|-------------|
| `--scope` | Show only `instance` or only `projects` environments. |
| `--direction` | Show only `promote` or only `apply` environments. |
| `--provider` | Show environments that use this provider. |
| `--limit` | Maximum number of results. |

Update `name`, `providerId`, `remote`, or `settings`. Send the complete `remote`
or `settings` object to replace it. You can't change the direction or scope.
Project environments need a dedicated provider.

Changing the provider type or repository closes reviews in n8n. The merge
requests stay open on the Git host.

```bash
echo '{"settings":{"schemaVersion":1,"baseBranchName":"main","createBranchOnPromotion":true}}' \
  | n8n-cli promotion-environment update env-1 --stdin
```

Deleting an environment removes its project links and local checkout. It
also deletes the provider and credentials if no other environment uses them.
Reviews close in n8n. Merge requests stay open on the Git host.

For Promote, close reviews for the linked project first. n8n needs push
access to remove the project from the base branch. If the host rejects the
push, n8n still deletes the environment. Check the warning and remove any
remaining files manually. Other Git errors stop the deletion.
Use `--json` to include warnings in the result. `--quiet` hides them.

## `promotion-environment connect` / `disconnect`

```bash
n8n-cli promotion-environment connect env-1
n8n-cli promotion-environment disconnect env-1
```

Use `connect` to clone the configured branch or check the credentials.
Other commands connect automatically.

`disconnect` removes the local checkout and asks other main instances to remove
theirs. It keeps the environment, credentials, and trusted SSH host keys.

## `promotion-environment promote`

Push team projects to Git. Projects with their own Promote environment are excluded.

```bash
n8n-cli promotion-environment promote env-1
n8n-cli promotion-environment promote env-1 -m "Promote team projects" --force
n8n-cli promotion-environment promote env-1 \
  --expected-preview-revision=<revision> --confirm-missing-dependencies
```

| Flag | Description |
|------|-------------|
| `-m, --message` | Git commit message. By default, n8n generates one. |
| `--force` | Overwrite the remote branch when it has diverged. |
| `--expected-preview-revision` | `revision` from `promote-check env-1 --json`. |
| `--confirm-missing-dependencies` | Promote without the missing dependencies. See [Confirm missing dependencies](#confirm-missing-dependencies). |

| Result | Exit code | What happened |
|--------|-----------|---------------|
| `promoted` | `0` | The team projects were pushed. JSON output includes `counts`, `git`, and `missingDependencies`: the confirmed dependencies that the branch does not hold. |
| `preview-changed` | `3` | The preview changed. Review it again before retrying. |
| `missing-dependencies` | `4` | Nothing was pushed. Resolve or confirm the missing dependencies. |

When nothing is missing, the command needs no confirmation and prints only the
success line. The results are the same as for
[`promote-selection`](#promotion-environment-promote-selection), which shows the
output of each result.

Personal projects are not included. A workflow on the branch that moved to a
personal project is refused, because Apply would delete it on the destination.
Move it back to its team project first. A workflow or folder on the branch that
moved to another team project is also refused while its old project still
exists, because Apply can't move it between projects. This command works on an
`instance` Promote environment only.

Run [`promote-check`](#promotion-environment-promote-check) first to see what
the Promote does not include. It also prints the `promote` command that confirms
exactly the dependencies that it lists.

## `promotion-environment promote-check`

Check which dependencies would be missing from the branch after promotion.

```bash
n8n-cli promotion-environment promote-check env-1
n8n-cli promotion-environment promote-check env-1 --json
```

```text
Cannot be promoted (2)
Move these dependencies from your personal project to a team project.
  Credential "My token" (httpHeaderAuth): used by Invoices
  Workflow "Notify owner": used by Weekly report

Warnings (1)
The source instance lacks these resources or you cannot access them.
  Variable "API_URL": used by Weekly report

The Promote needs --confirm-missing-dependencies. To confirm exactly this list, run:
  n8n-cli promotion-environment promote env-1 --expected-preview-revision=<revision> --confirm-missing-dependencies
```

The output has the groups and the lines that
[Missing dependencies](#missing-dependencies) describes. It never names the
project or the owner of a dependency. When nothing is missing, the command
prints `No missing dependencies and no warnings.`

The command only shows the lists. It exits `0` with or without entries.

When dependencies are missing, the last lines show the `promote` command that
confirms them. The command holds the `revision` of this check, so the
confirmation covers exactly the listed dependencies. Warnings need no
confirmation, so a check with only warnings shows no command.

Use `--json` to get the full check:

- `missingDependencies`: every credential, sub-workflow, and error workflow that
  the workflows of the team projects use and that the Promote does not include.
  A dependency can be in another project, outside your access, or in a personal
  project.
- `warnings`: the references to a credential, workflow, variable, or data table
  that does not exist on this instance, or to a data table that you can't access.
- `revision`: a hash of the two lists. It changes when one of them changes.

This command works on an `instance` Promote environment only. The API key needs
`promotions:promote`. For a project, use
[`list-changes <projectId> promote`](#promotion-environment-list-changes).

## `promotion-environment list-changes`

Preview the changes a project would send to Git or receive from Git.

```bash
n8n-cli promotion-environment list-changes proj-abc promote
n8n-cli promotion-environment list-changes proj-abc apply --json
```

Use `promote` with `promotions:promote` to preview changes to Git.
Use `apply` with `promotions:apply` to preview changes to this instance.

| Column | Description |
|--------|-------------|
| `TYPE` | `project`, `folder`, `workflow`, `credential`, `dataTable`, `variable`, or `tag`. |
| `ID` | The ID of the resource. |
| `NAME` | The name of the resource. A renamed resource shows its new name. |
| `CHANGE` | `added`, `modified`, `archived`, or `deleted`. |
| `FOLDER` | The folder that holds the resource. Empty at the top level of the project. |
| `USEDBY` | Up to three workflow IDs that use this credential, data table, variable, or tag. |
| `SELECTABLE` | `true` when you can select the resource. |

For `promote-selection` and `apply-selection`, pass workflow IDs to `-w`,
folder IDs to `--folder`, and credential IDs to `--credential`. Both commands
include project details. Check `SELECTABLE` before choosing IDs, especially
when `--format id-only` lists all resource types.

Promote includes credential names, types, descriptions, expressions, and settings.
Secret values stay on the source. Apply updates only names, descriptions, and
expressions. To include a data table, variable, or tag, select a workflow
from its `USEDBY` column.

When an open review holds the changes of the project, the command names the
review and lists nothing. You can promote again when the review is merged or
closed.

After the table, the command lists the
[missing dependencies](#missing-dependencies) of the workflows by group. For
`promote`, it also lists the warnings, and the lists cover every workflow of
the project. To find the entries of a selection, use `--json`: the `consumers`
of each entry hold the IDs of the workflows that use the dependency. The
command prints the lists on stderr, so stdout holds only the table. When
nothing is missing, the command prints only the table.

```text
TYPE      ID    NAME           CHANGE    FOLDER  USEDBY  SELECTABLE
--------  ----  -------------  --------  ------  ------  ----------
workflow  wf-1  Weekly report  modified  -       -       true
workflow  wf-2  Invoices       added     -       -       true

In another project (1)
You can access these projects, but this promotion excludes their dependencies.
  Credential "CRM" (hubspotApi): in project "Sales"; used by Weekly report, Invoices

Outside your access (1)
You do not have access to these dependencies.
  Workflow "Send alert": used by Weekly report

Cannot be promoted (1)
Move these dependencies from your personal project to a team project.
  Credential "My token" (httpHeaderAuth): used by Invoices

Warnings (1)
The source instance lacks these resources or you cannot access them.
  Variable "API_URL": used by Weekly report
```

Use `--json` to get the full preview:

- `commitSha` and `source`: the commit and branch that the preview read. Pass
  them to the `--expected-*` flags of Apply.
- `resources`: every changed resource, and the unchanged resources that give
  context, such as parent folders.
- `dependencies`: the resources that each workflow uses. `included: true` means
  that selecting the workflow sends the resource.
- `blocker`: the open review that holds the changes, if there is one.
- `check`, for `apply` only: what blocks the Apply. `check.missingDependencies`
  holds the missing dependencies of the Apply.
- `missingDependencies` and `warnings`, for `promote` only: the missing
  dependencies and the warnings of the Promote.
- `revision`: the value to pass to `--expected-preview-revision` of
  `promote-selection` or `apply-selection`.

## `promotion-environment list-apply-changes`

Preview changes to the instance, including which projects the import would delete.

```bash
n8n-cli promotion-environment list-apply-changes env-2
n8n-cli promotion-environment list-apply-changes env-2 --json
```

Run it before [`apply`](#promotion-environment-apply). This command works on an
`instance` Apply environment only. The API key needs `promotions:apply`.

The table has the same columns as
[`list-changes`](#promotion-environment-list-changes), with two differences:

- `PROJECT` names the project that holds the resource. Empty for instance-wide
  resources, such as a credential that no project holds.
- There is no `SELECTABLE` column. Apply takes every change, so you can't select
  a resource.

Apply deletes each team project that the package does not hold. The table lists
such a project as `deleted`, together with everything in it.

While project environments are on, projects that apply from their own
environment are left out.

After the table, the command lists the
[missing dependencies](#missing-dependencies) of the workflows by group, as
`list-changes` does for `apply`. The command prints them on stderr, so stdout
holds only the table. When nothing is missing, the command prints only the
table.

Use `--json` to get the full preview:

- `commitSha` and `source`: the commit and branch that the preview read. Pass
  them to the `--expected-*` flags of `apply`.
- `resources` and `dependencies`: as for `list-changes`.
- `check`: what blocks the Apply. A team project that Apply deletes is a
  `project-deletion` conflict. `movedWorkflows` and `movedFolders` list the
  workflows and folders that the branch and this instance hold in different
  projects, unless both projects apply from their own environment. Apply can't
  move them between projects, so it refuses them.
  `missingDependencies` holds the missing dependencies of the Apply.
- `revision`: the value to pass to `--expected-preview-revision`.

## Missing dependencies

A dependency is a credential, variable, data table, sub-workflow, or error
workflow that a workflow uses. Promote lists dependencies that would be missing
from the branch. Apply lists those the workflow still couldn't use after import.

Warnings identify missing references and data tables you can't access.
n8n checks `$vars.NAME` references. It skips data tables referenced by name
and sub-workflows, error workflows, or tables selected by an expression.

| Command | What it checks |
|---------|----------------|
| `list-changes <projectId> promote` | Missing dependencies and warnings for one project. |
| `promote-check <id>` | Missing dependencies and warnings for team projects. |
| `list-changes <projectId> apply` | Missing dependencies for one project. |
| `list-apply-changes <id>` | Missing dependencies across the instance. |
| `apply`, `apply-continue`, `apply-selection`, `apply-selection-continue` | Missing dependencies that block the import or remain after confirmation. |
| `promote`, `promote-selection` | Missing dependencies and warnings before confirmation, then dependencies still missing from the branch. |

The output never names the owner of a dependency. It shows the name, the type,
and the workflows that use the dependency. A workflow that does not exist, or
whose name you can't read, shows its ID as its name.

The output names the project of a dependency only in the group
`In another project`, because you can access that project:

```text
  Credential "CRM" (hubspotApi): in project "Sales"; used by Weekly report
```

With `--json`, the entry holds the project in `project`, with its `id` and
`name`. An entry of another group has no `project`.

The groups are the same as in the n8n UI. Each group shows its count. A group
without entries is not printed. Before the operation, each group also shows a
description line that tells what to do. The list after a confirmed Promote or
Apply has no such line. `Warnings` always keeps its line.

| Group | Operation | Meaning |
|-------|-----------|---------|
| `In another project` | Promote | The promotion excludes a dependency from another project you can access. |
| `Outside your access` | Promote | You do not have access to the dependency. |
| `Outside your access` | Apply | You can't add the dependency from here. It is in a project that you can't access, or the branch does not hold it. |
| `Cannot be promoted` | Promote | The dependency is in a personal project. Move it to a team project to promote it. When you can't access one of the entries, the group says that someone with access must move them. |
| `Needs your action` | Apply | Resolve dependencies marked `stops the Apply` before continuing. |
| `Warnings` | Promote | The reference points to something that does not exist on the source instance, or to a data table that you can't access. A warning needs no confirmation. |
| `Other` | Promote, Apply | The server sent a group that this version of the CLI does not know. The group has no description line. Use `--json` for the details. |

Each line shows one entry:

```text
  Credential "Billing API" (httpHeaderAuth): not on this instance; stops the Apply; used by Weekly report, Invoices
```

- The type: `Credential`, `Variable`, `Workflow`, or `Data table`. A sub-workflow
  and an error workflow are both `Workflow`. A type that this version of the CLI
  does not know shows as the server sent it.
- The name, and for a credential its credential type. A control character in a
  name, a credential type, or a workflow name shows as its escape, for example
  `\n` for a line break. Thus each entry stays on one line.
- For Apply, the reason. See the table below.
- `stops the Apply` when the Apply stops on the entry: resolve it first. Without
  it, the Apply continues without the dependency when you confirm. Nothing stops
  a Promote, so a Promote line never shows it.
- `used by`: the workflows that use the dependency. A line names up to five
  workflows and counts the rest, for example `(+2 more)`.
- For a conditional entry, the ID of the workflow and the condition. See
  [Conditional entries](#conditional-entries).

| Reason | Meaning |
|--------|---------|
| `not on this instance and not on the branch` | This instance does not have the dependency, and Apply can't add it. The branch holds the credential without an owner project, or the branch does not hold the workflow. |
| `not in this project and not on the branch` | Only for a data table: the project of the workflow does not have it, and the branch does not hold it. |
| `not on this instance` | The dependency does not exist on this instance. |
| `this project cannot use it` | The credential exists, but it is not shared with the project of the workflow. |
| `has another type on this instance` | A credential with this ID exists, but its type is different. |
| `its type is not installed on this instance` | This instance does not know the credential type. |
| `this project cannot use an instance credential` | The credential on this instance has a usage scope that the project can't use. |
| `archived on this instance` | The sub-workflow or error workflow is archived. |
| `archived by this Apply` | Only for a [conditional entry](#conditional-entries): the Apply archives the sub-workflow or error workflow when the selection includes it. |
| `deleted by this Apply` | Only for a [conditional entry](#conditional-entries): the Apply deletes the sub-workflow or error workflow when the selection includes it. |
| `its caller policy refuses the workflow` | The sub-workflow or error workflow does not let this workflow call it. |

### Conditional entries

`list-changes <projectId> apply` covers every workflow of the project on the
branch, before you select workflows. Some entries for a sub-workflow or an error
workflow depend on the selection. Such a line shows the ID of that workflow
after its name, and the condition at the end. The condition names the workflow
by the same ID, not the workflows after `used by`:

```text
  Workflow "Send alert" (id wf-9): not on this instance; used by Weekly report; only when the Apply does not include wf-9
  Workflow "Notify owner" (id wf-7): archived by this Apply; used by Invoices; only when the Apply includes wf-7
```

| Condition | Meaning |
|-----------|---------|
| `only when the Apply includes <id>` | The entry applies only when the selection of `apply-selection` includes the workflow with this ID. When the Apply archives or deletes that workflow, the reason is `archived by this Apply` or `deleted by this Apply`. The entry can also have another reason, for example `its caller policy refuses the workflow`. |
| `only when the Apply does not include <id>` | The entry applies only when the selection of `apply-selection` does not include the workflow with this ID. |

In the example, the first entry does not apply when the selection includes
`wf-9`. The second entry applies only when the selection includes `wf-7`: the
Apply then archives `wf-7`, which `Invoices` uses. An entry without a condition
applies to every selection. The result of an Apply has no conditional entries.
With `--json`, the entry has the field `condition`: `target-selected` or
`target-not-selected`.

### Output formats

The table and the lists are the output for people. When stdout is a terminal,
the CLI prints them by default. When stdout is not a terminal, for example in a
pipe or in a script, the CLI prints JSON by default. Pass `--format table` to
get the table and the lists there too. `--format id-only` prints the IDs in
place of the table, and keeps the lists. `--format json` gives JSON. `--json`
and `--jq` give JSON too, also when you pass another `--format`.

With JSON, each command prints the API response and no list. Nothing goes to
stderr: no first line and no command to run. The response holds the same
entries: `missingDependencies` and `warnings` for Promote, and
`check.missingDependencies` for Apply. A `promoted` or `applied` result holds
the confirmed entries in `missingDependencies`. See
[Read the JSON result](#read-the-json-result).

With `--quiet`, `list-changes`, `list-apply-changes`, and `promote-check` print
nothing: no table, no list, and no JSON. An Apply that is `blocked` and a
Promote that needs a confirmation print nothing and keep their exit codes.

## Confirm missing dependencies

If dependencies are missing, the CLI lists them and exits with code `4`
without making changes. Resolve them or use `--confirm-missing-dependencies`
to continue without them. Affected workflows can't publish until the
dependencies are available on the destination.

- With `promote` or `promote-selection`, the flag pushes changes without the missing dependencies.
- With `apply-continue` or `apply-selection-continue`, first resolve each entry
  marked `stops the Apply`. For example, someone with access may need to share a
  credential with the project. The flag confirms the remaining entries.

Warnings never block the operation or require confirmation.

### Confirm exactly the list that you reviewed

Set `--expected-preview-revision` to the `revision` from your preview.
Otherwise, you also confirm dependencies that went missing after your review.

| Command | Take the `revision` from |
|---------|--------------------------|
| `promote` | `promote-check <id> --json` |
| `promote-selection` | `list-changes <projectId> promote --json` |
| `apply-continue` | `list-apply-changes <id> --json` |
| `apply-selection-continue` | `list-changes <projectId> apply --json` |

When the list changed since that preview, the command changes nothing and exits
`3` (`preview-changed`). Review the new list, and run the command with the new
revision.

When an Apply needs only the confirmation, you set up nothing, so the preview
stays the same. The Continue command that the CLI prints keeps the revision that
you passed.

### Use in CI

A job has no reviewer, so it passes the flag. The exit code tells what happened.

```bash
# Promote the team projects. The confirmation covers every missing dependency
# when the command runs.
n8n-cli promotion-environment promote env-1 -m "Nightly promote" --confirm-missing-dependencies

# Or confirm only the list that a person reviewed. Keep the check of that review.
n8n-cli promotion-environment promote-check env-1 --json > check.json
n8n-cli promotion-environment promote env-1 -m "Nightly promote" \
  --expected-preview-revision="$(jq -r .revision check.json)" --confirm-missing-dependencies
# Exit 3: the list changed since the review. Nothing was pushed. Review again.

# Apply the branch tip. Exit 4 is a blocked Apply, and result.json holds the cause.
# Every other failure stops the job with its exit code.
if n8n-cli promotion-environment apply env-2 --json > result.json; then
  apply_exit=0
else
  apply_exit=$?
  [ "$apply_exit" -eq 4 ] || exit "$apply_exit"
fi

# Continue a blocked Apply with the confirmation, on the commit that result.json reports.
if [ "$apply_exit" -eq 4 ]; then
  n8n-cli promotion-environment apply-continue env-2 \
    --expected-environment-id="$(jq -r .environmentId result.json)" \
    --expected-branch="$(jq -r .git.branchName result.json)" \
    --expected-commit-sha="$(jq -r .git.commitSha result.json)" \
    --confirm-missing-dependencies
  # Exit 0: applied. Exit 3: the branch has a newer commit. Nothing was imported.
  # Exit 4: a cause that the confirmation does not cover remains. Nothing was imported.
fi
```

### Read the JSON result

When stdout is not a terminal, the CLI prints JSON and nothing on stderr. A
script or an agent has no first line to read and no printed command to run. Use
the JSON result.

Promote (`promote`, `promote-selection`): read `status`.

| `status` | Exit code | What to do |
|----------|-----------|------------|
| `promoted` | `0` | Nothing. The branch has the commit `git.commitSha`. |
| `preview-changed` | `3` | Review again, then promote with the new revision. |
| `missing-dependencies` | `4` | Run the same command again with `--confirm-missing-dependencies`. To confirm exactly the list that was reviewed, also pass `--expected-preview-revision` with the `revision` of `promote-check <id> --json`, or of `list-changes <projectId> promote --json` for a selection. |

Apply (`apply`, `apply-continue`, `apply-selection`, `apply-selection-continue`):
a `blocked` result needs only a confirmation when all of these are true:

- `check.missingBindings` is empty.
- `check.accessRequirements` is empty.
- `check.conflicts` is empty, or it holds only `destructive-change` and
  `project-deletion` entries, and you passed `--confirm-destructive-changes`.
- No entry of `check.missingDependencies` has `blocking: true`.

`check.missingProjects` never stops an Apply. Then run the Continue command of
the same kind (`apply-continue <id>`, or `apply-selection-continue <projectId>`
with the same `-w` and `--folder` flags). Build its flags from the result:

| Flag | Value |
|------|-------|
| `--expected-environment-id` | Environment ID from the preview. |
| `--expected-branch` | Branch name from the preview. |
| `--expected-commit-sha` | Full commit SHA from the preview (40 or 64 lowercase hex characters). |
| `--confirm-missing-dependencies` | No value. |

Keep the `--expected-preview-revision` and `--confirm-destructive-changes`
flags that you passed. Otherwise, resolve the causes first. A
`destructive-change` or `project-deletion` conflict needs
`--confirm-destructive-changes` instead.

```bash
# True when a blocked Apply without --confirm-destructive-changes needs only the confirmation.
jq -e '.status == "blocked"
  and (.check.missingBindings | length) == 0
  and (.check.accessRequirements | length) == 0
  and (.check.conflicts | length) == 0
  and ((.check.missingDependencies // []) | any(.blocking) | not)' result.json
```

## `promotion-environment promote-selection`

Push selected workflows, folders, and credentials to the project's Promote
branch or the instance default.

```bash
n8n-cli promotion-environment promote-selection proj-abc -w wf-1 -w wf-2
n8n-cli promotion-environment promote-selection proj-abc -w wf-1 -m "Promote checkout flow"
n8n-cli promotion-environment promote-selection proj-abc --folder folder-1
n8n-cli promotion-environment promote-selection proj-abc --credential cred-1
n8n-cli promotion-environment promote-selection proj-abc
n8n-cli promotion-environment promote-selection proj-abc -w wf-1 \
  --expected-preview-revision=<revision>
n8n-cli promotion-environment promote-selection proj-abc -w wf-1 \
  --expected-preview-revision=<revision> --confirm-missing-dependencies
```

| Flag | Description |
|------|-------------|
| `-w, --workflow` | Workflow ID to promote. Repeat to select more. |
| `--folder` | Folder ID to promote. Repeat to select more. |
| `--credential` | ID of a credential that the project owns. Repeat to select more. |
| `-m, --message` | Git commit message. By default, n8n generates one. |
| `--expected-preview-revision` | `revision` from `list-changes proj-abc promote --json`. |
| `--confirm-missing-dependencies` | Promote without the missing dependencies of the selected workflows. See [Confirm missing dependencies](#confirm-missing-dependencies). |

| Result | Exit code | What happened |
|--------|-----------|---------------|
| `promoted` | `0` | The selection was pushed. JSON output includes `counts`, `git`, and `missingDependencies`: the confirmed dependencies that the branch does not hold. |
| `preview-changed` | `3` | The preview changed. Review it again before retrying. |
| `missing-dependencies` | `4` | Nothing was pushed. Resolve or confirm the missing dependencies. |

If confirmation is required, the CLI lists the
[missing dependencies](#missing-dependencies) and the warnings on stderr. The
last line is the same command with `--confirm-missing-dependencies`. It keeps
your `-w`, `--folder`, `-m`, and `--expected-preview-revision` flags.

```text
Promote needs a confirmation. Nothing was pushed.

In another project (1)
You can access these projects, but this promotion excludes their dependencies.
  Credential "Billing API" (httpHeaderAuth): in project "Sales"; used by Weekly report, Invoices

Outside your access (1)
You do not have access to these dependencies.
  Workflow "Send alert": used by Weekly report

Warnings (1)
The source instance lacks these resources or you cannot access them.
  Variable "API_URL": used by Weekly report

To promote without the missing dependencies, run:
  n8n-cli promotion-environment promote-selection proj-abc -w wf-1 -w wf-2 -m 'Promote checkout flow' --confirm-missing-dependencies
```

A confirmed Promote exits `0`. It lists on stderr the dependencies that it left
out, without the description lines of the groups, and prints the success line
on stdout:

```text
The branch does not hold these dependencies:

In another project (1)
  Credential "Billing API" (httpHeaderAuth): in project "Sales"; used by Weekly report, Invoices

Outside your access (1)
  Workflow "Send alert": used by Weekly report

Promoted selection to main as commit 4f2a9c1d.
```

With `--json`, the output is the API response for each result, and no list.

The project's own details (name, icon, description, and telemetry tags) are
always pushed. Without `-w`, `--folder`, and `--credential`, the command
promotes only the project, for example a new empty project. A selected
credential is written under the folder of its owner project. Its file holds
the name, type, description, expression values, and settings, and names the
fields that stay behind. It never holds a secret value. You need
`credential:read` for it, and the project must own it. A selected folder is
pushed with the folders above it. A renamed or moved folder moves the workflows inside it on the
branch, without changing their content. When the branch already matches the
selection, the command fails with "Nothing to promote".

Archived workflows stay on the branch as archived. A selected workflow that was
deleted leaves this project's branch. A selected workflow that moved into or out
of the project since the branch was written is refused: move it back
first. The request fails before any write if the branch does not hold a
deleted workflow under this project.

## `promotion-environment apply`

Import the latest package from the configured branch. This can remove projects,
workflows, and folders missing from the branch.

```bash
n8n-cli promotion-environment apply env-2
n8n-cli promotion-environment apply env-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha> \
  --expected-preview-revision=<revision>
```

| Flag | Description |
|------|-------------|
| `--expected-environment-id` | Environment ID from the preview. |
| `--expected-branch` | Branch name from the preview. |
| `--expected-commit-sha` | Full commit SHA from the preview (40 or 64 lowercase hex characters). |
| `--expected-preview-revision` | `revision` from `list-apply-changes env-2 --json`. |

By default, the command applies the latest commit. To apply a specific commit,
pass the environment ID, branch, and full commit SHA together. Include
`--expected-preview-revision` to check for changes on this instance.

| Result | Exit code | What happened |
|--------|-----------|---------------|
| `applied` | `0` | The package was imported. JSON output includes `counts`, `warnings`, and `missingDependencies`: the confirmed dependencies that are still missing. |
| `source-changed` | `3` | The environment, branch, or commit is not the one you reviewed. Nothing was imported. Review the changes again. |
| `preview-changed` | `3` | The preview changed. Review it again before retrying. |
| `blocked` | `4` | Nothing was imported. Resolve the reported issues or confirm the changes with `apply-continue`. |

A `blocked` Apply with a cause that you must resolve prints the count of each
cause, and then the [missing dependencies](#missing-dependencies) by group. An
Apply that only needs a confirmation prints no counts. The
`Outside your access` count holds only the entries that stop the Apply. Such an
entry is in no other count, so it can be the only cause. The title of the group
below the counts shows the count of all its entries.

The first line tells which case you have:

- `Apply is blocked.` A cause stops the Apply. Resolve the missing bindings,
  access requirements, and conflicts, and each dependency with
  `stops the Apply`. Then run the `apply-continue` command of the output. That
  command has no `--expected-preview-revision`, because the preview changes
  when you resolve a cause.
- `Apply needs a confirmation.` Nothing must be resolved, but dependencies stay
  missing. The output shows the `apply-continue` command with
  `--confirm-missing-dependencies` and the flags that you passed. See
  [Confirm missing dependencies](#confirm-missing-dependencies).

A project that the branch holds and that this instance does not have does not
stop the Apply. A destructive data table change or a project deletion does not
stop it when you passed `--confirm-destructive-changes`. Without that flag, the
first line is `Apply is blocked.`, and the output tells you to add the flag. The
CLI never adds it to a printed command.

```text
Apply is blocked. Nothing was imported.
  Missing projects:    0
  Missing credentials: 1
  Missing variables:   0
  Access requirements: 0
  Conflicts:           0
  Outside your access: 0

Needs your action (2)
Resolve any dependency marked "stops the Apply" before continuing.
  Credential "Billing API" (httpHeaderAuth): not on this instance; stops the Apply; used by Weekly report, Invoices
  Workflow "Send alert": archived on this instance; used by Weekly report

Outside your access (1)
These dependencies are missing from the branch or belong to a project you cannot access.
  Credential "Shared CRM" (hubspotApi): not on this instance; used by Invoices

Run with --json for the details. After you resolve them, run:
  n8n-cli promotion-environment apply-continue env-2 --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha>
The dependencies that do not stop the Apply need a confirmation. To apply without them, add --confirm-missing-dependencies after you resolve the others.
```

An Apply that only needs a confirmation:

```text
Apply needs a confirmation. Nothing was imported.

Needs your action (1)
Resolve any dependency marked "stops the Apply" before continuing.
  Workflow "Send alert": archived on this instance; used by Weekly report

Outside your access (1)
These dependencies are missing from the branch or belong to a project you cannot access.
  Credential "Shared CRM" (hubspotApi): not on this instance; used by Invoices

Run with --json for the details. To apply without these dependencies, run:
  n8n-cli promotion-environment apply-continue env-2 --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha> --confirm-missing-dependencies
```

An Apply that you confirmed exits `0`. It lists on stderr the dependencies that
are still missing on this instance, without the description lines of the
groups, and prints the success line on stdout. The list also holds a `Warnings`
group for the references that were already missing on the source instance.

```text
These dependencies are still missing on this instance:

Needs your action (1)
  Workflow "Send alert": archived on this instance; used by Weekly report

Outside your access (1)
  Credential "Shared CRM" (hubspotApi): not on this instance; used by Invoices

Applied main at commit <full sha> to the instance.
```

With `--json`, the output is the full result for each status. For `blocked`, the
`check` object lists each missing project, missing binding, access
requirement, conflict, and missing dependency. Existing variable values on this
instance are kept.

Apply makes the team projects on this instance match the package. It deletes
each team project that the package does not hold, with all its workflows,
credentials, and data tables. The Apply check reports each such project as a
`project-deletion` conflict.

While project environments are on, projects that apply from their own
environment are left out. For a `project-deletion` conflict, a project can use
its own environment on the source instance, or the source instance did not
promote it back yet. Check this before you confirm the deletion.

Workflows and folders move within their project to match the branch, and folders
take the name on the branch. `counts.workflows.moved` is part of
`counts.workflows.updated`. `counts.folders.moved` and `counts.folders.renamed` are
parts of `counts.folders.updated`. Unless both projects apply from their own
environment, a workflow or folder that the branch and this instance hold in
different projects is refused before any write, and nothing is imported.

This command works on an `instance` Apply environment only. The API key needs
`promotions:apply`.

## `promotion-environment apply-continue`

Continue a blocked import after resolving the reported issues. Projects with
their own Apply environment are excluded.

```bash
n8n-cli promotion-environment apply-continue env-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha>
n8n-cli promotion-environment apply-continue env-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha> \
  --expected-preview-revision=<revision> --confirm-destructive-changes
n8n-cli promotion-environment apply-continue env-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha> \
  --confirm-missing-dependencies
```

Use the environment ID, branch, and full commit SHA from the blocked result.
See [Apply a reviewed commit](#apply-a-reviewed-commit) for the flags.
Exit `3` means you need a new review. On exit `4`, resolve any remaining
issues before retrying.

Setting up bindings changes the preview, so an earlier
`--expected-preview-revision` no longer matches. To continue only with a preview
that you reviewed, run `list-apply-changes env-2 --json` again and pass its new
`revision`.

Add `--confirm-destructive-changes` to also apply destructive data table
changes and delete projects:

- Removed or retyped columns. The values in those columns are removed. Rows and
  other columns are kept.
- Team projects that the package does not hold. Each project is deleted with
  everything in it. You can't undo this.

Without `--expected-preview-revision`, the flag applies all such changes when
the command runs. This includes changes and projects that the blocked Apply did
not report. With `--expected-preview-revision`, the flag covers only the changes
and project deletions of the preview that you reviewed. Without the flag, a
destructive change or a project deletion blocks the command, and it exits `4`.

Add `--confirm-missing-dependencies` to apply without the missing dependencies
that do not stop the Apply. See
[Confirm missing dependencies](#confirm-missing-dependencies).

## Apply a reviewed commit

```bash
# 1. Review the changes. Take the source, commit SHA, and revision from the same
#    response as the rows: a second request can read a newer commit.
n8n-cli promotion-environment list-apply-changes env-2 --json > reviewed-changes.json
jq '{commitSha, source, revision}' reviewed-changes.json

# 2. Apply that commit only, and only while this instance matches the preview.
n8n-cli promotion-environment apply env-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<sha from step 1> \
  --expected-preview-revision=<revision from step 1>

# 3. On exit code 3, the source or this instance changed. Go back to step 1.
# 4. On exit code 4, the first line of the output tells what to do: see the apply command.
#    In a script, see "Read the JSON result".
```

## `promotion-environment apply-selection`

Apply selected workflows, folders, and credentials from Git. Use the IDs from
[`list-changes proj-abc apply`](#promotion-environment-list-changes).

```bash
n8n-cli promotion-environment apply-selection proj-abc -w wf-1 -w wf-2
n8n-cli promotion-environment apply-selection proj-abc -w wf-1 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha> \
  --expected-preview-revision=<revision>
n8n-cli promotion-environment apply-selection proj-abc --folder folder-1
n8n-cli promotion-environment apply-selection proj-abc --credential cred-1
n8n-cli promotion-environment apply-selection proj-abc
```

| Flag | Description |
|------|-------------|
| `-w, --workflow` | Workflow ID to apply. Repeat to select more. |
| `--folder` | Folder ID to apply. Repeat to select more. |
| `--credential` | ID of an existing project credential on the branch. Repeat to select more. |
| `--expected-environment-id` | Environment ID from the preview. |
| `--expected-branch` | Branch name from the preview. |
| `--expected-commit-sha` | Full commit SHA from the preview (40 or 64 lowercase hex characters). |
| `--expected-preview-revision` | `revision` from `list-changes proj-abc apply --json`. |

The project's name, icon, description, and telemetry tags always come from the
branch. Without `-w`, `--folder`, and `--credential`, the command applies only
the project. Selected IDs on the branch are imported. A selected credential
that the project owns gets its name, description, and expression values from
the branch. Its secrets, settings, and type stay. You need `credential:update`
for it. A selected credential that this instance does not have blocks the Apply
with exit code `4`, and nothing is imported. Set it up in the n8n UI, then run
the continue command that the output prints. Apply leaves a credential of
another project as it is. A selected workflow that this project
owns but the branch does not hold is removed. Unselected content stays unchanged. A selected
workflow or folder is created, or moves within the project to match the branch,
together with the folders above it, and those folders take the name on the
branch. Other folders stay as they are. A selected workflow, or a folder that the
branch holds in this project, that the branch and this instance hold in different
projects is refused before any write. Without the `--expected-*` flags, the command applies the branch tip;
with them, it applies only the source that you reviewed. Pass all three flags or
none. With `--expected-preview-revision`, the command applies only when this
instance still matches the preview that you reviewed.

The results and exit codes are the same as for `apply`: `applied` (`0`),
`source-changed` (`3`), `preview-changed` (`3`), and `blocked` (`4`). When it exits `4`, the output shows
the `apply-selection-continue` command to run after you resolve the bindings; it
resends the same selection. It also shows the
[missing dependencies](#missing-dependencies) by group, as `apply` does. When
the Apply only needs a confirmation, that command has
`--confirm-missing-dependencies`. With `--json`, the output is the full result
for each status.

The API key needs `promotions:apply`, and the role of its owner must be able
to apply in the project. The environment is the project's own Apply
environment when it has one, otherwise the instance Apply environment.

## `promotion-environment apply-selection-continue`

Continue a blocked project import after resolving the reported issues.

```bash
n8n-cli promotion-environment apply-selection-continue proj-abc -w wf-1 -w wf-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha>
n8n-cli promotion-environment apply-selection-continue proj-abc -w wf-1 -w wf-2 \
  --expected-environment-id=env-2 --expected-branch=main --expected-commit-sha=<full sha> \
  --confirm-missing-dependencies
```

Resend the same `-w`, `--folder`, and `--credential` flags. The three `--expected-environment-id`,
`--expected-branch`, and `--expected-commit-sha` flags are required: use the
`environmentId`, `git.branchName`, and `git.commitSha` that the blocked Apply
reported. Setting up bindings changes the preview, so an earlier
`--expected-preview-revision` no longer matches. To apply only a preview that you
reviewed, run `list-changes proj-abc apply --json` again and pass its new
`revision`. The command runs the Apply check again. The results and exit codes
are the same as for `apply-selection`. The server keeps no session, so run the
command again when it exits `4`.

Add `--confirm-destructive-changes` to also apply destructive data table
changes: removed or retyped columns. The values in those columns are removed.
Rows and other columns are kept. The flag applies all such changes when the
command runs. This includes changes that the blocked Apply did not report.
Without the flag, a destructive change blocks the command, and it exits `4`.

Add `--confirm-missing-dependencies` to apply without the missing dependencies
of the selected workflows that do not stop the Apply. See
[Confirm missing dependencies](#confirm-missing-dependencies).

## `promotion-environment list-missing-projects` / `create-missing-projects`

Find or create team projects missing from this instance. To apply changes to
one project, its ID must match the one on the branch.

```bash
n8n-cli promotion-environment list-missing-projects env-2
n8n-cli promotion-environment create-missing-projects env-2
n8n-cli promotion-environment create-missing-projects env-2 -p proj-abc -p proj-def
n8n-cli promotion-environment create-missing-projects env-2 --admin proj-abc=user-123
```

Projects are matched by ID, not by name. Each project is created empty, with the
ID, name, icon, description, and telemetry tags from the package. You become its
project admin. Use `--admin <projectId>=<userId>` to add another user as project
admin of a new project. Nothing else is imported. For a project Apply
environment, link the new project with `add-project`. Then apply changes to each
project with `apply-selection`.

Without `-p`, the command creates every missing project. Each result has the
status `created`, `already-exists`, `failed`, or `admin-failed`. For
`admin-failed`, the project exists, but the admin was not assigned. Assign the
admin with `project add-member`. The command exits `1` when a project could not
be created or its admin could not be assigned.

## `promotion-environment list-projects` / `add-project` / `remove-project`

Link team projects to a `projects`-scoped environment.

```bash
n8n-cli promotion-environment list-projects env-3
n8n-cli promotion-environment add-project env-3 proj-abc
n8n-cli promotion-environment remove-project env-3 proj-abc
```

A project can have one environment for each direction. A new link needs an
environment without a linked project. A direction without a project environment
uses the default environment.

`add-project` with an Apply environment reads the repository of the environment.
The repository must hold this project and no other project, else the link fails
and nothing is saved.

`add-project` with a Promote environment first removes the project from the
repository of the default Promote environment, when that repository holds the
project. n8n commits the removal to the base branch and pushes it, without a
promotion branch or an approval. The provider credentials need push access to
this base branch. When the Git host refuses the push, for example on a protected
branch, n8n still links the project, and the repository of the default Promote
environment still holds the project. The next Promote of the default
environment includes its removal. The text output prints the reason as
`Warning: <message>` on stderr. `--quiet` hides it. The JSON output returns it
in `warnings`. Other Git errors are those of a `promote`, and nothing is saved.
A repeated link and an Apply link make no commit. Open promotion
reviews of the default Promote environment that hold the project stop the
link. Another operation on the project environment also stops it.

`remove-project` with a Promote environment first removes the project from the
base branch of its repository with a commit, when the repository holds the
project. The provider credentials need push access to that base branch. When
the Git host rejects the push, for example on a protected branch, n8n still
unlinks the project and prints a warning on stderr: the files of the
project are still in the repository, so remove them by hand if needed. Other Git
errors stop the unlink, and nothing changes. `--json` keeps the warnings in the
output, and `--quiet` prints nothing. With an Apply environment it changes
nothing in Git. n8n refuses the unlink while project environments are off, and
when you cannot update the project. A project that is linked to another
environment of that direction stops the unlink. Open promotion reviews of a
Promote environment that hold the project stop the unlink. Close them first.
Another operation on a Promote environment also stops its unlink: try again when
it finishes.

## `promotion-review list` / `get`

List Inbox reviews by most recent activity or get a review by ID. Use `--state`
to choose `open` (default) or `closed`. Each review includes the merge request
link, branch, requester, approver, and state.

```bash
n8n-cli promotion-review list
n8n-cli promotion-review list --state=closed --limit=20
n8n-cli promotion-review get <reviewId> --json
```

`reviewState` is `open`, `changes_requested`, `merged` or `closed`. The approver
is set only for a merged review. `title`, `webUrl` and `headCommitSha` come from
the Git host. When the host does not answer, they are `null`, `hasConflicts` is
`false`, and `remoteError` tells why. A review that your Inbox does not show
returns "not found".

## `promotion-settings get` / `update`

Choose when GitLab promotions need approval. Instance owners and admins can
always approve. Project admins and editors can approve reviews for their
projects if they didn't contribute to the promotion.

```bash
n8n-cli promotion-settings get
n8n-cli promotion-settings update --require-approval=alwaysRequired
```

When reviews are on, `--require-approval` controls when GitLab opens a merge request.

| Value | Behavior |
|-------|----------|
| `whenConfigured` (default) | Follow the environment's `createBranchOnPromotion` setting. |
| `alwaysRequired` | Open a merge request for every promotion. |

Generic Git always pushes to the base branch.
