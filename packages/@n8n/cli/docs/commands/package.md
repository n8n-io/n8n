# package

Move workflows, Agents, Skills, and Preferences between instances in `.n8np` files.
You can also transfer folders and whole projects.

> **Beta** — Breaking changes can occur without a new major version.
> All exports and imports use format 1.

## Migrate to format 1

Pause package transfers and Promotions during a rolling upgrade. Upgrade the
import destinations first, then the export sources. Resume transfers only when
all instances that handle them use the current schema. This also applies to packages that
contain only workflows.

Export older preview packages again from the upgraded source. The importer rejects
formats 2 and 3. Some older archives also use format 1, but they must match the
current schema. For example, the importer rejects flat Skill files.
Retrying the old archive or changing its manifest version does not convert it.
If only the archive remains, restore it on an isolated instance that accepts its
format. Back up that instance, upgrade it, and export the package again. Verify
the contents before you import the new archive into the destination.

### Existing Promotions branches

A legacy Skill file in any project blocks a selective push, even if you select
only workflows in another project. Before you resume Promotions:

1. Back up the branch. Compare its Skill files with the source instance. Resolve
   any changes that exist only on the branch before you replace files.
2. From the upgraded source, export the affected Skills and the Agents that pin
   them together. To preserve pins, enable the Agent Skill promotions preview on
   the source. Use the exported snapshots and references, not hand-written IDs.
3. On a copy of the branch, replace the legacy Skill files and corresponding
   Agent references. Review the diff for changes to IDs, pins, and unrelated
   files. Test the promotion against a non-production destination before merging.

Do not use a full instance Promote to convert legacy files. It replaces the
managed package and can remove Skills and Agents that the export excludes.

## `package export`

Export selected items or whole projects. Use `--project-id` separately from
`--agent-id`, `--workflow-id`, and `--folder-id`. You can add Skills and
Preferences to either selection or export them separately.
Repeat an ID flag to select more than one item.

```bash
n8n-cli package export --agent-id=reviewer --agent-id=helper --dependency-policy=include-in-package -o agents.n8np
n8n-cli package export --agent-id=reviewer --workflow-id=tool -o mixed.n8np
n8n-cli package export --skill-id=guide -o skills.n8np
n8n-cli package export --project-id=abc --include-skills -o project-with-skills.n8np
n8n-cli package export --workflow-id=abc --output=export.n8np
n8n-cli package export -w abc -w def -o team.n8np
n8n-cli package export --folder-id=xyz -o folders.n8np
n8n-cli package export --project-id=abc -o project.n8np
n8n-cli package export -p abc -p def -o projects.n8np
n8n-cli package export -w abc --include-variable-values=false -o export.n8np
n8n-cli package export -w abc --include-tags=false -o export.n8np
```

| Flag | Description |
|------|-------------|
| `--skill-id` | Project or instance Skill ID. |
| `--include-skills` | Include all Skills in the selected projects. Requires `--project-id`. |
| `--agent-id` | Agent ID. |
| `-w, --workflow-id` | Workflow ID. |
| `--folder-id` | Folder ID. Includes all subfolders. |
| `-p, --project-id` | Project ID. |
| `-o, --output` | Output path. Defaults to `export.n8np`. |
| `--include-variable-values` | Include variable values by default. Set to `false` to export only names and types. |
| `--include-tags` | Include workflow tags by default. Set to `false` to omit them. |
| `--include-archived` | Set to `true` to include archived workflows in folders and archived workflows and Agents in projects. Direct ID selections always include archived items. They stay archived on import. |
| `--dependency-policy` | `fail` (default) stops the export if a dependency is missing. `include-in-package` adds accessible dependencies recursively. `reference-only` lists them as requirements. |
| `--version-policy` | `latest` (default) exports drafts. `published-strict` requires published versions. `prefer-published` uses drafts as a fallback. `ignore-unpublished` skips unpublished workflows and Agents. |
| `--credential-export-policy` | `expression-values-only` (default) exports expressions and values needed to show their fields. `expressions-and-settings` also includes settings such as switches, dropdowns, and allowed domains. `no-values` exports only the credential ID, name, type, and description. Secrets stay on the source instance. |

Select at least one item. Your API key needs the scope for each selection.

- Agents require `agent:export`.
- Workflows and folders require `workflow:export`.
- Whole projects require `project:export`, which covers their Agents and workflows.
- Selected Skills and `--include-skills` require `skill:export` and read access to the Skills.
- [Preferences](#preferences) require `aiPreference:export`.
- Exporting referenced variable values requires `variable:list`.

Export summaries include Agent counts from the server, including added dependencies.
JSON output includes these counts and the selected Agent IDs.

Agent channels exclude credential IDs. See [Import results](#import-results)
for channel setup.

`--version-policy` determines which workflow and Agent definitions and
dependencies to export. Workflow names, settings, and tags always use their
current values. So do Agent IDs, names, and MCP availability.
With `ignore-unpublished`, use `reference-only` to list unpublished
dependencies as requirements. Otherwise, a missing dependency stops the export.

Skills have no published versions. Direct selections and Agents that follow the latest
version include a snapshot of the current saved content. By default, exported Agents
follow the latest version. When the source exports a pin, the package includes the exact
snapshot that the Agent uses.

With the Agent and Skill Promotions preview enabled, each exported Skill includes
its n8n Assistant and MCP client availability in `skill-metadata.json`. If the preview
is off on the destination, n8n rejects the entire package when it contains these
settings. A change to these settings alone does not create a Skill version.

Synced and stopped-sync Skills export saved content without contacting the source.
The destination gets an editable copy. Source connections, credentials, pending
updates, and check results stay on the source instance. Workflow references inside
Skill content keep their source IDs.

The dependency policy also covers static workflow references and disabled
Agent references. With `reference-only`, dependencies must already exist on
the destination.

## `package import`

Import a `.n8np` archive. If it contains Agents, enable the Agents module and
use this command. `package import-selection` doesn't support Agents.

```bash
n8n-cli package import --file=agents.n8np --id-policy=source --publishing-policy=match-source
n8n-cli package import --file=export.n8np
n8n-cli package import --file=export.n8np --project-id=<id> --conflict-policy=skip
n8n-cli package import --file=export.n8np --conflict-policy=fail --credential-missing-mode=must-preexist
n8n-cli package import --file=export.n8np --project-id=<id> --credential-conflict-policy=overwrite
n8n-cli package import --file=export.n8np --conflict-policy=fail --bindings='{"credentials":{"<sourceId>":"<targetId>"}}'
```

| Flag | Description |
|------|-------------|
| `--file` | Required path to the `.n8np` file. |
| `--skill-id` | Select a Skill directly. Repeat for more or omit to use the package selection. n8n also imports Skills needed by Agents it creates or updates. |
| `--delete-skill-id` | Delete an unused destination Skill. Repeat to delete more Skills. |
| `--conflict-policy` | For existing Agents and workflows, `new-version` (CLI default) saves the imported version and archives or restores the item to match the package. `skip` keeps the current version. `fail` stops the import. See [Skills](#skills) for Skill conflicts. |
| `-p, --project-id` | Destination project ID. Defaults to your personal project. Alias `--project`. |
| `--folder-id` | Destination folder ID. Defaults to the project root. Alias `--folder`. |
| `--publishing-policy` | Choose which Agents and workflows to publish. See [Publishing policies](#publishing-policies). |
| `--id-policy` | `source` uses package IDs for new Agents and workflows. Matches keep their destination IDs. Other ID conflicts block the import. |
| `--missing-node-type-mode` | If a node type or version is missing, `fail` (default) stops the import. `import-anyway` saves affected Agents and workflows without publishing them. |
| `--project-conflict-policy` | For a matching project ID, `merge` (default) keeps project details, `overwrite` updates the supplied details, and `fail` stops the import. **By default, `overwrite` also removes missing workflows.** |
| `--folder-conflict-policy` | Defaults to `--project-conflict-policy` for project packages and `merge` otherwise. `merge` reuses existing folders. `fail` stops on a match. `overwrite` requires `--project-conflict-policy=overwrite`. It removes missing workflows at the project root and in package folders. It removes other folders only if empty. |
| `--overwrite-deletion-policy` | With folder overwrite, `archive` (default) keeps workflows and execution history recoverable. `hard-delete` permanently deletes both. Check `removedWorkflows[].deletion` for workflows that stayed archived because n8n could not delete them immediately. |
| `--credential-matching-mode` | `id-only` (default) matches by ID. `name-and-type` requires an exact name and type. `type-only` accepts any credential of that type. For the last two modes, n8n checks project, shared, then global credentials and uses the most recently updated match in the first matching group. |
| `--credential-missing-mode` | `create-stub` (default) creates an empty credential. `create-with-values` uses available package values or creates an empty credential. `must-preexist` stops the import if a credential is missing. Complete the credentials in `credentials.stubbed` and `credentials.incomplete` before publishing affected workflows or Agents. |
| `--credential-conflict-policy` | `keep-existing` (default) preserves credentials. `overwrite` updates names and expressions for credentials the destination projects own. It can replace or clear descriptions. It preserves secrets, arrays, and OAuth connections. `fail` stops the import if even a description would change. Both `overwrite` and `fail` require permission to update credentials to compare values. |
| `--data-table-matching-mode` | `by-id` matches tables by ID within the project, even after a rename. |
| `--data-table-missing-mode` | `create` (default) creates an empty table with the package ID and columns. `must-preexist` stops the import. `do-nothing` skips missing tables. The import never copies rows. |
| `--data-table-schema-conflict-policy` | `keep-existing` (default) requires matching column names and types but allows extra columns. `fail` rejects any difference. `overwrite` changes the table for all workflows and deletes values in removed or retyped columns. `overwrite-non-destructive` rejects those changes. Renames preserve values when the package includes column IDs. |
| `--variable-missing-mode` | `create-with-value` (default) uses the package value or an empty string. `create-stub` always creates an empty variable. `do-nothing` lists missing names in `variables.missing`. `must-preexist` stops the import. |
| `--variable-conflict-policy` | `keep-existing` (default) preserves existing values. `fail` rejects different values. `overwrite` replaces the project or global value. Changing a global variable affects every project that uses it. If two projects would set different values for the same variable, create project variables or import the projects separately. |
| `--skill-parent-policy` | Import Skills into the destination project (`project`, default) or the instance (`global`). Omit for project packages. |
| `--variable-parent-policy` | Create variables in the destination project (`project`, default) or globally (`global`). Omit for project packages. |
| `--tag-missing-mode` | `create` (default) adds missing tags with their package IDs and names. `do-nothing` skips them. |
| `--tag-conflict-policy` | `skip` (default) omits conflicting tags. `fail` stops the import. `rename` uses the package name for a matching ID or the package ID for a matching name. If the ID and name match different tags, `rename` stops the import. |
| `--bindings` | Map package credential IDs to destination IDs before automatic matching. For example, `{"credentials":{"sourceId":"destinationId"}}`. |

### Publishing policies

| Policy | Effect on imported Agents and workflows |
|--------|-----------------------------------------|
| `preserve-published-state` (default) | Keep new items unpublished. Republish an update only if the destination was published and the package includes the active source version. |
| `match-source` | Publish the version active on the source. If the package omits that version, leave publication unchanged. If the source has no published version, unpublish the matching item. |
| `publish-all` | Publish all imported items. |
| `unpublish-all` | Keep new items unpublished and unpublish updated items. |

Skipped items keep their status. Archived Agents and workflows stay unpublished.

### Import permissions

Your API key needs the import scopes for the contents of the package.
Your role must also allow each change in the destination project.

| Item | Required API key scopes |
|------|-------------------------|
| Workflows | `workflow:import`. To publish or unpublish, add `workflow:activate` or `workflow:deactivate`. To archive, restore, or remove, add `workflow:delete`. |
| Agents | `agent:import` and `agent:read`. Changes can require `agent:create`, `agent:update`, `agent:publish`, `agent:unpublish`, or `agent:delete` (archive or restore). |
| Skills | `skill:import` for direct selections. Changes can require `skill:create`, `skill:update`, or `skill:delete`. |
| Preferences | See [Preferences](#preferences). |
| Projects | `project:create` for new projects or `project:update` to change existing details. |
| Folders | `folder:create` or `folder:delete` to create or remove folders. |
| Data tables | `dataTable:create` or `dataTable:update` to create or change tables. |
| Variables | `variable:create` or `variable:update` to create or change variables. |
| Credentials | `credential:create` or `credential:update` to create or change credentials. |
| Tags | `tag:create` or `tag:update` to create tags or change their names or IDs. |

Your license must support folder or variable changes if the import makes them.

### Import results

An import can succeed even if publication fails. The imported versions stay
saved. Check `workflows[].publishing` and `agents[].publishing` for details.

| `state` | What happened |
|---------|---------------|
| `failed` | n8n tried to publish or unpublish and failed. Check `error` for the cause. |
| `blocked` | No version is active. Check `blockedReason` to see why n8n blocked publication. |
| `unchanged` with `skippedPublishReason` | n8n blocked publication and kept an earlier version active. |

Agent results include the source and destination IDs in `bindings.agents`
and totals in `counts.agents`. Check `channels` for each Agent.

- `reused` keeps the existing connection and applies the package settings.
- `setup-required` saves settings without a connection. Open `setupUrl` to
  connect the channel before publishing the Agent.

The package excludes credentials used only by channels. Configure the external
app, such as a Slack app, to send events to the destination Agent.

For created and updated Agents, the import removes destination channels that
the package does not contain. Skipped Agents stay unchanged.

If the import stops, the command returns a nonzero exit code and lists the
issues. Check for conflicts, missing dependencies, and permissions before retrying.

Under the default `--credential-missing-mode=create-stub`, missing credentials
are stubbed instead of blocking the import. Under `id-only`, a missing credential
that several projects use blocks the import with the reason
`used-in-several-projects`. Create the credential and share it with the projects,
bind it with `--bindings`, or import with `--credential-matching-mode=name-and-type`.

### Skills

Select Skills independently with `--skill-id`. Whole-project exports include
all project Skills when `--include-skills` is set. Skills that an exported Agent
uses remain dependencies. The import preserves Skill IDs, frontmatter,
instructions, and supported reference files.

In a project package, Skills under a project belong to that project. Top-level
Skills are Global. For packages without projects, use `--skill-parent-policy global`
to import all Skills as Global. The default is the target project.

Direct Skill imports require the `skill:import` API-key grant. Each change also
requires its action grant: `skill:create`, `skill:update`, or `skill:delete`.
Export requires `skill:export`. The caller must have access to each Skill.

Protected instances reject Skill changes during package planning and apply.

- `new-version` saves changed content as a new local version. It also applies
  renames. `skip` keeps existing content. `fail` blocks different content.
  Under `new-version` and `fail`, a source version UUID without a local mapping
  can create a local version even if the content is identical. This requires
  `skill:update` on an existing Skill. Retries reuse the mapping. The import
  does not merge text.
- The import rejects an ID in another scope or a duplicate name. This rule
  applies to Skills you select and to Skills that Agents use.
  A sync link on the destination Skill blocks the import before any writes,
  even if the content is identical or the policy is `skip`.
- New versions update consumers that follow latest. Published and pinned
  versions stay unchanged. Plans and results include `followingAgentCount`.
- Removal is explicit. A missing or empty Skills collection removes nothing.
  A requested removal fails if an Agent still references the Skill, including
  a published version.
- Synced Skills travel as content snapshots. Source connections, credentials,
  and authentication do not travel. New destination Skills have source `import`.
- Results include `skills` and `counts.skills` with created, updated, unchanged,
  skipped, and deleted totals. Skill conflicts, including Agent dependencies,
  return HTTP 409 with a `skill-conflict` issue and `skillId`. If a later import step fails
  after Skill writes, the CLI shows the saved Skill outcomes and counts. With
  `--json`, it also writes them to standard output. The command exits with an
  error in both modes.

The importer keeps exact Agent pins and maps source version UUIDs to local version UUIDs. `skip` keeps
the destination content current. It still saves missing snapshots required by new
Agents. When needed, it appends a copy of the kept content last. The highest local
version remains current. A retry reuses saved mappings and adds no duplicate history.
For a new Skill used only by pins, the last required snapshot in package order
becomes current. Package order does not indicate source version age.
Source snapshots become editable copies without a sync link. External-source updates
do not update these destination copies.

Skill results include `skills[].snapshots`: version mappings, all added version
UUIDs, the preservation UUID, the final current UUID, and the independent-copy policy.
Successful Agent results include `skillRefs` with the committed local pins. Use
`--json` to inspect these fields. A later failure includes only committed Skill results.
Adding versions to an existing Skill reports `updated`. Keeping different current
content without adding versions reports `skipped`. An import with no content
difference or writes reports `unchanged`.
This import path keeps workflow mentions within snapshots unchanged.

Enable Skills on the destination. The import leaves dependencies of skipped
Agents unchanged unless you select those dependencies separately.

A Skill contains Markdown instructions and can include supporting files of
any type. Text files stay as text. Binary files use Base64.

- Each path is relative to the skill folder and has 512 characters or fewer. It
  cannot go up a folder or replace `SKILL.md`.
- A skill has 500 supporting files or fewer.
- A text file has 1,048,576 characters or fewer. A binary file has 1,398,104
  Base64 characters or fewer, which is about 1 MiB.
- The supporting files of a skill total 2,097,152 characters or fewer. A binary
  file counts with its Base64 length.
- The Markdown instructions have 65,536 characters or fewer. They do not count
  toward the supporting-file limits.

An Agent reads text files through `load_skill`. An Agent run does not load
binary files, so `load_skill` does not list them or return their contents.

## `package import-selection`

Import selected workflows, Skills, and Preferences from a `.n8np` project package.
Use `--selected-project-id` to choose one source project. n8n uses the same ID
on the destination and creates the project if needed.

Separate IDs with commas or repeat the list flags. Use the deletion lists to
remove items. With `new-version`, n8n can also archive or restore selected
workflows to match the package. See [Preferences](#preferences) for Preference flags.

The following policies are fixed.

| Resource | Policy |
|----------|--------|
| Projects | Merge the selected project with the target project. |
| Folders | Merge only the folders on the path from the project root to each selected workflow. |
| Tags | Create missing tags referenced by imported workflows. Skip tag conflicts. |
| Data tables | Match referenced tables by ID. Create missing tables. Reject incompatible schemas. |
| Credentials | Match referenced credentials by ID. They must already exist. Keep their current names and values. |
| Variables | Referenced variables must already exist. Keep their current values. |

Keep the destination IDs of selected workflows out of `--deleted-workflow-ids`.
The import rejects an overlap even if the workflow is missing, archived, or skipped.
Check `removedWorkflows[].deletion` for the result. If n8n can't delete a
workflow immediately, the workflow stays archived.

```bash
n8n-cli package export --project-id=<id> --output=project.n8np
n8n-cli package import-selection --file=project.n8np --selected-project-id=<id> --selected-workflow-ids=<id1>,<id2>
n8n-cli package import-selection --file=project.n8np --selected-project-id=<id> --selected-workflow-ids=<id1> --deleted-workflow-ids=<id3>
```

| Flag | Description |
|------|-------------|
| `--file` | Required path to the `.n8np` project package. |
| `--selected-project-id` | Required project ID from the package. |
| `--selected-workflow-ids` | Workflow IDs to import from this project. |
| `--deleted-workflow-ids` | Destination workflow IDs to remove. n8n ignores missing IDs. |
| `--selected-skill-ids` | Skill IDs to import. |
| `--deleted-skill-ids` | Destination Skill IDs to delete. |
| `--conflict-policy` | For matching workflows, `new-version` (default) saves the imported version, `skip` keeps the current version, and `fail` stops the import. See [Skills](#skills) for Skill conflicts. |
| `--id-policy` | `source` uses package IDs for new workflows. Existing workflows keep their IDs. |
| `--overwrite-deletion-policy` | `archive` (default) keeps removed workflows and their execution history recoverable. `hard-delete` permanently deletes both. Check `removedWorkflows[].deletion` for the result. |

See [Import permissions](#import-permissions) for the scopes each change requires.
Existing project details stay unchanged, so you don't need `project:update`.
Workflow publication follows [`match-source`](#publishing-policies).

When the import is blocked, the command exits non-zero and lists the blocking
issues.

## Preferences

Packages can transfer project, instance, and your own personal AI Preferences.
Personal Preferences apply to you in all projects. Project Preferences can belong
to team or personal projects. Feature settings and project roles stay local.

Use `--preference-id` for instance and personal Preferences. Repeat it to
select more than one. For a project package, `--include-preferences=true`
includes project Preferences. For standalone project Preferences, specify
the destination with `--project-id`.

You own imported personal Preferences. An ID that belongs to another user or
scope blocks the import. Promotions exclude personal Preferences.

The first two commands use a personal or instance Preference.

```sh
n8n-cli package export --preference-id=<uuid> --output=preferences.n8np
n8n-cli package import --file=preferences.n8np
n8n-cli package export --project-id=<id> --include-preferences=true --output=project.n8np
n8n-cli package import --file=preferences.n8np --project-id=<destination-id>
n8n-cli package import --file=preferences.n8np --project-id=<destination-id> --preference-conflict-policy=replace
n8n-cli package import-selection --file=project.n8np --selected-project-id=<id> --selected-preference-ids=<uuid>
```

| CLI option | API field | Behavior |
| --- | --- | --- |
| `--preference-id` | `preferenceIds` | Preference IDs to export. Personal Preferences must belong to you. |
| `--include-preferences` | `includePreferences` | Include Preferences from `projectIds`. Defaults to false. |
| `--preference-conflict-policy` | `preferenceConflictPolicy` | `fail` (default), `skip`, or `replace`. Applies to changed content with the same ID. |
| `--selected-preference-ids` | `selectedPreferenceIds` | Preference IDs to import with `import-selection`. Omit to skip Preferences. |
| `--deleted-preference-ids` | `deletedPreferenceIds` | Destination Preference IDs to delete. The package must contain a Preferences collection. |

Full imports include all Preferences in the package. Selection imports support
personal and instance Preferences and those in the selected project.

Identical content stays unchanged. Use `--preference-conflict-policy=replace`
to update content and keep the original source and creator. You can delete
only the IDs you specify. Personal Preferences must belong to you. Project
Preferences must belong to a destination project.

Enable Preferences on both instances. Protected environments allow imports of
personal Preferences and Preferences in personal projects only. n8n checks
access, IDs, duplicate text, content length, and the limit of 50 Preferences
per scope before saving changes.

Check `preference-conflict` issues for conflicts (HTTP 409) or permission,
validation, and availability errors (HTTP 422). If a later step fails, earlier
changes remain. Check `preferences` and `counts.preferences` before retrying.

Export requires `aiPreference:export`. Import requires `aiPreference:import`.
Changes also require `aiPreference:create`, `aiPreference:update`, or
`aiPreference:delete`.
