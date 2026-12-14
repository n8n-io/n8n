export const PACKAGE_TAGS = ['N8nPackage'];

export const EXPORT_SUMMARY =
	'Beta: Export agents, workflows, Skills, folders, projects, or Preferences as an n8n package';
export const EXPORT_DESCRIPTION =
	'**Beta** — breaking changes may still occur without major version bump.\n\n' +
	'Export agents, workflows, and folders, or whole projects, as a gzipped tar\n' +
	'archive (.n8np). Provide `agentIds`/`workflowIds`/`folderIds`, or `projectIds`.\n' +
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
	'Select Preferences with `preferenceIds`, or include project Preferences with ' +
	'`includePreferences=true`. Personal Preferences require explicit IDs and must belong to the caller. ' +
	'Project Preferences can belong to team or personal projects. Preference export also needs ' +
	'`aiPreference:export`. Without Skill pins, packages with Preferences or a Skill selection ' +
	'use format 2, also when the selection finds no Skills. They require a destination that ' +
	'supports this format. Older readers reject them. Other packages without Skill pins keep format 1.\n' +
	'Use `skillIds` for selected project or instance Skills. Use `includeSkills` with ' +
	'`projectIds` to include all project Skills. These options require `skill:export`. ' +
	'Direct Skill selections and Agent followers include the current saved version. ' +
	'Pinned references and published Agents include their exact saved Skill versions, ' +
	'with frontmatter and supported reference files. Other history stays out of the package. ' +
	'Synced Skills use saved content without contacting the source. ' +
	'Source connections, credentials, and pending updates do not travel. ' +
	'Only packages with Skill pins, from a manual pin or a published Agent, use format 3. ' +
	'Older destinations reject that format.\n';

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
	'field controls matches for both Agents and workflows. It replaces `workflowConflictPolicy`; ' +
	'the old field is rejected. `idPolicy` and `publishingPolicy` also apply to both kinds. ' +
	'They replace the workflow-specific and Agent-specific fields, which are rejected. ' +
	'Maximum upload size is `N8N_ENDPOINTS_PAYLOAD_SIZE_MAX` ' +
	'MB (default 16).\n\n' +
	'The package must declare its manifest at `manifest.json` and include every file the ' +
	'manifest references.\n\n' +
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
	'do not require write grants. Creating a project or instance skill requires `skill:create`, ' +
	'saving a new version requires `skill:update`, and explicit removal requires `skill:delete`. ' +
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
	'Selected Skill imports require `skill:import` and need no Agent or workflow grants. Send `skillIds` as a JSON array ' +
	'to select Skills, or omit it to use the package selection. Send `deletedSkillIds` for explicit ' +
	'removals. Unselected Skills remain unchanged. Instance Skills need no destination project. ' +
	'Project Skills use the destination project of the import. Skill conflicts are checked before ' +
	'writes. Source-managed destinations and Skills used by consumers cannot be removed. ' +
	'In formats 1 and 2, identical Skill content creates no version. `new-version` updates followers of latest and keeps ' +
	'published pins unchanged. Results include `skills` and `counts.skills`. Error metadata ' +
	'includes saved Skill outcomes if a later step fails. Protected instances reject ordinary ' +
	'Skill writes. The importer accepts formats 1, 2, and 3. Unsupported files or unavailable Skills fail.\n\n' +
	'Format 3 imports selected Skill snapshots and maps source version UUIDs to local UUIDs. ' +
	'Agent pins keep their exact content. Under `skip`, missing pinned snapshots can still add versions; ' +
	'the import appends a preservation copy when needed to keep destination content current. ' +
	'The highest local version remains current. Retries reuse saved mappings. Source snapshots become ' +
	'editable, unsynced copies. External-source updates do not update these copies. A destination Skill ' +
	'with a sync link blocks the import. Results include `skills[].snapshots` and successful ' +
	'Agents include their committed `skillRefs`. Workflow mentions within snapshots retain their source IDs.\n\n' +
	'Selected-Agent exports use this endpoint. Agent content is rejected by `/import-selection`, ' +
	'directory imports, and Promotions before writes.\n\n' +
	'Preferences keep their UUIDs. Identical content is a no-op. Changed content requires ' +
	'`preferenceConflictPolicy=replace`; the default is `fail`. `deletedPreferenceIds` removes only ' +
	'explicit UUIDs. Personal Preferences belong to the importing user. An ID owned by another user ' +
	'blocks the import. Standalone project Preferences use the requested team or personal project. ' +
	'Missing collections and unselected rows stay local. ' +
	'Preferences must be available, and protected environments reject ordinary shared writes. ' +
	'Preference import requires `aiPreference:import`, plus `aiPreference:create`, ' +
	'`aiPreference:update`, or `aiPreference:delete` for the planned writes. Skipped Preferences ' +
	'need no write grant. Results include `preferences` and ' +
	'`counts.preferences`. Conflicts appear as `preference-conflict` issues. Preferences are validated ' +
	'before package writes and applied after other content writes. Later failures retain earlier ' +
	'changes and return completed Preference results and counts.\n\n' +
	'Example multipart fields: `conflictPolicy=new-version`, `idPolicy=source`, ' +
	'`publishingPolicy=match-source`, ' +
	'and `bindings={"credentials":{"source-credential":"target-credential"}}`.';

export const IMPORT_409_DESCRIPTION =
	'Import blocked by at least one conflict among the issues — an Agent or workflow identity conflict, ' +
	'a Skill conflict, a folder conflict, a tag conflict (rename drift or name collision), a data table conflict ' +
	'(id owned by another project, or a name that another table in the project has), a variable ' +
	'whose bundled value differs from the resolved target, or a selected destination also named ' +
	'for deletion.';
export const IMPORT_422_DESCRIPTION =
	'Import blocked by non-conflict issues only — for example unresolved credentials or ' +
	'variables, invalid Agent definitions or dependencies, node types this instance does not have, ' +
	"a delete the caller may not perform, a folder or workflow write that the caller's " +
	'project role does not allow, or ' +
	'variable stubs whose creation would exceed the instance variable quota. ' +
	'In formats 1 and 2, an Agent Skill dependency conflict returns 422, also under `conflictPolicy=fail`. ' +
	'The import reports it as an `agent-invalid` issue on the Agent, with the path `skills.<skillId>`. ' +
	'Format 3 reports Skill conflicts as `skill-conflict` issues with HTTP 409.';

export const IMPORT_SELECTION_SUMMARY =
	'Beta: Import selected workflows and Skills from an n8n package';
export const IMPORT_SELECTION_DESCRIPTION =
	'**Beta** — breaking changes may still occur without major version bump.\n\n' +
	'Imports chosen workflows and Skills from one source project of a gzip-compressed tar ' +
	'package (`.n8np`), instead of the whole package. Send the archive as the multipart field ' +
	'`package`. The import is **additive** (cherry-pick): it never removes a workflow the ' +
	'selection omits. It creates or updates only the workflows named in ' +
	'`selectedWorkflowIds`, and deletes only the destination workflows named in ' +
	'`deletedWorkflowIds`. Use `selectedSkillIds` to import selected Skills and ' +
	'`deletedSkillIds` for explicit removals. These fields are JSON arrays. Omitted Skill ' +
	'lists leave Skills unchanged. Skill selections require `skill:import`. Skill actions require `skill:create`, `skill:update`, or ' +
	'`skill:delete`. Unchanged Skills need no write scope. No workflow grant is needed for ' +
	'a Skill-only selection. Instance Skills keep instance scope. Project Skills must belong ' +
	'to the selected project.\n\n' +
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
	'here; only `conflictPolicy`, `idPolicy`, and `overwriteDeletionPolicy` ' +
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
	'and `workflow:activate`. Preference selection requires `aiPreference:import`, plus ' +
	'`aiPreference:create`, `aiPreference:update`, or `aiPreference:delete` for the planned writes. ' +
	'Skipped Preferences need no write grant.';

export const IMPORT_SELECTION_409_DESCRIPTION =
	'Import blocked by at least one conflict among the issues — for example a workflow ' +
	'source-id conflict under `conflictPolicy=fail`, or a selected destination also ' +
	'named for deletion (`workflow-removal-conflict`).';
export const IMPORT_SELECTION_422_DESCRIPTION =
	'Import blocked by non-conflict issues only — for example a delete the caller may not ' +
	"perform (`workflow-removal-forbidden`), a folder or workflow write that the caller's " +
	'project role does not allow, unresolved credentials, or node types this instance does ' +
	'not have.';
