export const PACKAGE_TAGS = ['N8nPackage'];

export const EXPORT_SUMMARY =
	'Beta: Export agents, workflows, Skills, folders, projects, or Preferences as an n8n package';
export const EXPORT_DESCRIPTION =
	'**Beta** — breaking changes may still occur without major version bump.\n\n' +
	'Export a gzipped tar archive (`.n8np`). The destination must support package format 1.\n' +
	'Use `agentIds`, `workflowIds`, or `folderIds`, or use `projectIds` for whole projects.\n' +
	'Do not combine these two groups. Each exported folder includes its nested\n' +
	'folders. Whole projects include their agents when the agents module is enabled.\n' +
	'Explicit agent selections require the agents module. Empty projects export\n' +
	'project metadata only. `versionPolicy` selects the version for both agents and\n' +
	'workflows and defaults to `latest`. `dependencyPolicy` applies to both entity\n' +
	'types and defaults to `fail` when a required definition is absent from the\n' +
	'package. The response is streamed as `application/gzip` with a `Content-Disposition`\n' +
	'attachment header. Requires the n8n Packages feature to be licensed.\n\n' +
	'API key scopes: `agent:export` is required for explicitly selected agents.\n' +
	'`workflow:export` is required for explicitly selected workflows or folders.\n' +
	'`project:export` is sufficient for whole-project exports, including their\n' +
	'agents and workflows. Included dependencies need no additional API key scope.\n' +
	"The caller's project permissions apply to all included entities. When\n" +
	'`includeVariableValues` is true (the default) and exported entities reference\n' +
	'variables, `variable:list` is also required. Exports that reference no variables\n' +
	'do not need it.\n\n' +
	'Agent definitions include referenced skills, custom tools, and schedules.\n' +
	'Knowledge base files and runtime data are excluded.\n\n' +
	'Preferences are saved AI instructions. Use `includePreferences` for the selected projects ' +
	'or `preferenceIds` for individual project, instance, or personal Preferences. You can export ' +
	'only your own personal Preferences. Both options require `aiPreference:export`.\n\n' +
	'Skills you select with `skillIds` or `includeSkills` use the latest saved version. ' +
	'Use `skillIds` for project or instance Skills, or set `includeSkills=true` to include all ' +
	'Skills in the selected projects. Both options require `skill:export` and read access.\n\n' +
	'When the export uses the published version of an Agent, it includes the exact Skill ' +
	'versions recorded at publication. Agent drafts follow the latest saved Skill versions ' +
	'by default. Enable the Agent and Skill Promotions preview to keep draft pins. The preview ' +
	'also includes Skill availability settings for the Assistant and MCP.\n\n' +
	'Synced Skills include saved content, frontmatter, and supporting files, but no source ' +
	'connections, credentials, or pending updates.\n';

export const EXPORT_422_DESCRIPTION =
	'A requested workflow cannot be exported because its stored data is invalid. ' +
	'The message names the workflow and the invalid fields.';

export const EXPORT_200_DESCRIPTION =
	'A gzipped tar archive containing the exported package contents.';
export const EXPORT_COUNTS_HEADER_DESCRIPTION =
	'JSON-serialized per-entity counts of what actually ended up in the\n' +
	'package (after folder bundling and auto-inclusion), e.g.\n' +
	'`{"agents":1,"workflows":2,"folders":1,"credentials":0,"dataTables":0,"variables":0,"tags":0}`.\n';

export const IMPORT_SUMMARY = 'Beta: Import an n8n package into a project';
export const IMPORT_DESCRIPTION =
	'**Beta** — breaking changes may still occur without major version bump.\n\n' +
	'Imports Agent-only, workflow-only, Preference-only, Skill-only, mixed, and whole-project packages. The Agents module ' +
	'must be active for packages that contain Agents. Send the gzip-compressed tar ' +
	'archive (`.n8np`) as the multipart field `package`. Optional routing uses form fields `projectId` ' +
	'and `folderId` (omit or send empty for defaults). Every optional mode/policy field ' +
	'(credential, Agent, workflow, project, folder, data table, variable, and tag) takes its default ' +
	'when omitted; the one non-fixed default is `folderConflictPolicy`, which follows ' +
	'`projectConflictPolicy` on a project package. The required `conflictPolicy` ' +
	'field controls matches for Agents, workflows, and Skills. It replaces `workflowConflictPolicy`; ' +
	'the old field is rejected. `idPolicy` and `publishingPolicy` apply to Agents and workflows. ' +
	'They replace the workflow-specific and Agent-specific fields, which are rejected. ' +
	'Maximum upload size is `N8N_ENDPOINTS_PAYLOAD_SIZE_MAX` ' +
	'MB (default 16).\n\n' +
	'Only package format 1 is supported. The package must include `manifest.json` and every ' +
	'file it references.\n\n' +
	'Credential and dependency references are resolved before writes. Request bindings support ' +
	'credential overrides only. Agent and workflow identities are matched automatically.\n\n' +
	'Agent packages require `agent:import` and `agent:read`. Workflow packages require ' +
	'`workflow:import`. Mixed packages require both import grants. A project package requires ' +
	'`project:create` when it creates a project, and `project:update` when ' +
	'`projectConflictPolicy=overwrite` changes the details of an existing project. An import ' +
	'requires `folder:create` only when it creates a folder, and a license that supports ' +
	'folders only when it creates, changes or removes a folder. It requires ' +
	'`dataTable:create` only when it creates a data table. Planned Agent actions also ' +
	'require `agent:create`, `agent:update`, `agent:publish`, or `agent:unpublish`. Skipped Agents ' +
	'do not require write grants. Creating a Skill requires `skill:create`. Adding a version ' +
	'or changing availability on an existing Skill requires `skill:update`. Removing a Skill ' +
	'requires `skill:delete`. ' +
	'When the import publishes a workflow, including a republish under ' +
	'`preserve-published-state`, the API key needs `workflow:activate`. When it unpublishes ' +
	'one, the key needs `workflow:deactivate`. Skipped workflows and workflows marked as ' +
	'archived in the package need neither publication scope. Archiving or restoring a matched ' +
	'workflow needs `workflow:delete`. Restoring and publishing a workflow requires both ' +
	'`workflow:delete` and `workflow:activate`. Archiving or restoring a matched Agent needs ' +
	'`agent:delete`. ' +
	'Creating a missing credential requires `credential:create`. ' +
	"Destination-project permissions and dependency scopes still apply. The caller's role in " +
	'the target project must allow each folder and workflow that the import creates or ' +
	'changes. Otherwise the import returns `folder-write-forbidden` or ' +
	'`workflow-write-forbidden` before any write. A workflow package with folders checks ' +
	'`folder:create` and `folder:update` first, and returns 403 when the role lacks them.\n\n' +
	'The response contains Agent summaries in `agents`, source IDs in `bindings.agents`, and ' +
	'totals in `counts.agents`. Definition import and publication have separate outcomes. ' +
	'Check `agents[].publishing.state` and `workflows[].publishing.state` for publication ' +
	'results, including `failed`. A publication failure retains the imported definition and ' +
	'returns HTTP 200.\n\n' +
	'Selecting or removing Skills requires `skill:import`. A Skill-only import needs no Agent ' +
	'or workflow permissions. The import also includes Skills that imported Agents need. ' +
	'Only project Skills need a target project. Imported Skills do not sync with the source. ' +
	'A synced destination Skill blocks import even under `skip`. You cannot remove Skills in use. ' +
	'Protected instances reject Skill changes. Availability settings for the Assistant and MCP ' +
	'require the Agent and Skill Promotions preview on the destination.\n\n' +
	'With `fail` or `new-version`, importing a Skill version for the first time can add a local ' +
	'version even if the content is identical. With `skip`, the import can still add missing ' +
	'versions that Agents pin. Both cases require `skill:update` on an existing Skill. Retries ' +
	'reuse saved versions. Content changes affect all Agents that follow the latest version, ' +
	'even outside the package. Pins and workflow references stay unchanged.\n\n' +
	'Check `skills`, `skills[].snapshots`, `counts.skills`, and `agents[].skillRefs` for results. ' +
	'If a later step fails, the error reports saved Skill changes.\n\n' +
	'Selected-Agent exports use this endpoint. Agent content is rejected by `/import-selection`, ' +
	'directory imports, and Promotions before writes.\n\n' +
	'To import Preferences, enable them on the destination and grant `aiPreference:import`. ' +
	'Changes also require `aiPreference:create`, `aiPreference:update`, or `aiPreference:delete`. ' +
	'Preferences keep their IDs. Personal Preferences belong to the importing user. An ID owned ' +
	'by another user blocks import. For project Preferences exported without their project, ' +
	'set `projectId`. Protected environments block changes to shared Preferences.\n\n' +
	'The import checks Preferences before writes and applies them after other content. ' +
	'Conflicts appear as `preference-conflict` issues. If a later step fails, earlier changes ' +
	'remain. The error includes completed results and counts.\n\n' +
	'Example multipart fields: `conflictPolicy=new-version`, `idPolicy=source`, ' +
	'`publishingPolicy=match-source`, ' +
	'and `bindings={"credentials":{"source-credential":"target-credential"}}`.';

export const IMPORT_409_DESCRIPTION =
	'Import blocked by at least one conflict among the issues — an Agent or workflow identity conflict, ' +
	'a Skill conflict, a folder conflict, a tag conflict (rename drift or name collision), a data table conflict ' +
	'(id owned by another project, or a name that another table in the project has), a variable ' +
	'whose bundled value differs from the resolved target, or a selected destination also named ' +
	'for deletion. Skill conflicts, including Agent dependencies, return a `skill-conflict` issue.';
export const IMPORT_422_DESCRIPTION =
	'Import blocked by non-conflict issues only — for example unresolved credentials or ' +
	'variables, invalid Agent definitions or dependencies, node types this instance does not have, ' +
	"a delete the caller may not perform, a folder or workflow write that the caller's " +
	'project role does not allow, or ' +
	'variable stubs whose creation would exceed the instance variable quota.';

export const IMPORT_SELECTION_SUMMARY =
	'Beta: Import selected workflows, Skills, and Preferences from an n8n package';
export const IMPORT_SELECTION_DESCRIPTION =
	'**Beta** — breaking changes may still occur without major version bump.\n\n' +
	'Import selected workflows, Skills, and Preferences from a project package (`.n8np`). ' +
	'Only package format 1 is supported. Send the archive as the multipart field ' +
	'`package`. The import is **additive** (cherry-pick): it never removes a workflow the ' +
	'selection omits. It creates or updates only the workflows named in ' +
	'`selectedWorkflowIds`, and deletes only the destination workflows named in ' +
	'`deletedWorkflowIds`. Use `selectedSkillIds` to import selected Skills and ' +
	'`deletedSkillIds` for explicit removals. These fields are JSON arrays. Omitted Skill ' +
	'lists leave Skills unchanged. Skill selections require `skill:import` and, for changes, ' +
	'`skill:create`, `skill:update`, or `skill:delete`. No workflow permission is needed for ' +
	'a Skill-only selection. Instance Skills keep their scope. Project Skills must belong to ' +
	'the selected project. A synced destination Skill blocks import even under `skip`. ' +
	'With `fail` or `new-version`, the first import of a Skill version can add a local version, ' +
	'even if the content is identical. This requires `skill:update` on an existing Skill. ' +
	'Importing availability settings for the Assistant or MCP requires the Agent and Skill ' +
	'Promotions preview on the destination.\n\n' +
	'`selectedProjectId` names the single source project the selection is scoped to (its id ' +
	'as it appears in the package). The selected workflows are written into the instance ' +
	'project whose id matches that source project, which is created if it does not yet exist; ' +
	'there is no separate target-project field. `selectedWorkflowIds` are source ids within ' +
	'that project; ids that belong to another project are dropped. `deletedWorkflowIds` are ' +
	'destination ids in the same project; an absent id is a tolerated no-op, and a delete ' +
	'needs the `workflow:delete` scope. A delete id must not match the destination id of a ' +
	'selected workflow, including when `conflictPolicy=skip`. This overlap returns a ' +
	'409 before any writes.\n\n' +
	'The package must be a project package (a workflow package is rejected with a 400). The ' +
	'cherry-pick conflict policies (folder, tag, and project) are fixed and are not accepted ' +
	'here; only `conflictPolicy`, `preferenceConflictPolicy`, `idPolicy`, and `overwriteDeletionPolicy` ' +
	'are configurable. Maximum upload size is `N8N_ENDPOINTS_PAYLOAD_SIZE_MAX` MB (default ' +
	'16). ' +
	'The API key also needs `project:create` when the selected project does not exist. The ' +
	'import never changes an existing project, so it never needs `project:update`. It needs ' +
	'`folder:create` and a license that supports folders only when it creates a folder for a ' +
	'selected workflow, or a folder above it. ' +
	'Packages that contain Agents are rejected before writes. Use the ordinary import endpoint ' +
	'for selected-Agent exports. `conflictPolicy` replaces `workflowConflictPolicy`, and ' +
	'`idPolicy` replaces `workflowIdPolicy`. The old fields are rejected. ' +
	'Publication remains fixed to `match-source`. When `match-source` publishes a selected ' +
	'workflow, the API key also needs `workflow:activate`. When it unpublishes one, the key ' +
	'needs `workflow:deactivate`. Archiving or restoring a matched workflow also needs ' +
	'`workflow:delete`. Restoring and publishing a workflow requires both `workflow:delete` ' +
	'and `workflow:activate`.\n\n' +
	'Use `selectedPreferenceIds` to import Preferences and `deletedPreferenceIds` to remove them. ' +
	'Both require `aiPreference:import` and, for changes, `aiPreference:create`, ' +
	'`aiPreference:update`, or `aiPreference:delete`. Skipped Preferences need no write permission.';

export const IMPORT_SELECTION_409_DESCRIPTION =
	'Import blocked by at least one conflict among the issues — for example a workflow ' +
	'source-id conflict under `conflictPolicy=fail`, or a selected destination also ' +
	'named for deletion (`workflow-removal-conflict`).';
export const IMPORT_SELECTION_422_DESCRIPTION =
	'Import blocked by non-conflict issues only — for example a delete the caller may not ' +
	"perform (`workflow-removal-forbidden`), a folder or workflow write that the caller's " +
	'project role does not allow, unresolved credentials, or node types this instance does ' +
	'not have.';
