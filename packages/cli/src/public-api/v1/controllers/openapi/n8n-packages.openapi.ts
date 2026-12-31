export const PACKAGE_TAGS = ['N8nPackage'];

const BETA_NOTE = '**Beta** — Breaking changes can occur without a new major version.\n\n';

export const EXPORT_SUMMARY = 'Beta: Export an n8n package';
export const EXPORT_DESCRIPTION =
	BETA_NOTE +
	'Download a `.n8np` archive. The source needs a license for n8n packages. The destination must support format 1.\n\n' +
	'Select at least one item. You can combine Agents, workflows, and folders, or export whole projects instead. You can also export Skills and Preferences separately or with either selection.\n\n' +
	'**API key scopes by selection**\n\n' +
	'- Agents require `agent:export`.\n' +
	'- Workflows and folders require `workflow:export`.\n' +
	'- Projects require `project:export`, which covers their Agents and workflows.\n' +
	'- Selected Skills require `skill:export`.\n- Preferences require `aiPreference:export`.\n' +
	'- Exporting referenced variable values requires `variable:list`.\n\n' +
	'You need access to all included items. Dependencies require no extra export scopes.\n\n' +
	'Agents include referenced Skills, custom tools, and schedules. The package excludes knowledge base files and runtime data. Synced Skills include saved content only.\n\n' +
	'Skills selected with `skillIds` or `includeSkills` use their latest saved versions. When the export uses a published Agent version, it keeps the Skill versions recorded at publication. Draft Agents follow the latest saved Skill versions unless the Agent and Skill Promotions preview is on. The preview also includes Skill availability settings for n8n Assistant and MCP clients.';

export const EXPORT_422_DESCRIPTION =
	'A workflow contains invalid data. The message identifies the workflow and fields to fix.';
export const EXPORT_200_DESCRIPTION = 'Gzip-compressed tar archive (`.n8np`).';
export const EXPORT_COUNTS_HEADER_DESCRIPTION =
	'JSON counts include folder contents and dependencies added during export. For example, `{"agents":1,"workflows":2,"folders":1,"credentials":0,"dataTables":0,"variables":0,"tags":0}`. The `skills` and `preferences` counts are optional.';

const UPLOAD_NOTE =
	'Upload a format 1 `.n8np` archive in the `package` form field. `N8N_PAYLOAD_SIZE_MAX` sets the upload limit (default 16 MB).\n\n';

const IMPORT_SCOPES =
	'**API key scopes**\n\n' +
	'Include the import scope for each type you select. Additional scopes depend on what the import changes.\n\n' +
	'- Workflows require `workflow:import`. Publishing requires `workflow:activate` and unpublishing requires `workflow:deactivate`. Archiving, restoring, or deleting requires `workflow:delete`.\n' +
	'- Selected Skills require `skill:import`. Changes require `skill:create`, `skill:update`, or `skill:delete`. To import availability settings, enable the Agent and Skill Promotions preview on the destination. Changing these settings requires `skill:update` on an existing Skill.\n' +
	'- To import Preferences, enable them on the destination and grant `aiPreference:import`. Changes require `aiPreference:create`, `aiPreference:update`, or `aiPreference:delete`.\n' +
	'- New projects require `project:create`. New data tables require `dataTable:create`.\n- New folders require `folder:create`. Folder changes require a license that supports folders.';

export const IMPORT_SUMMARY = 'Beta: Import an n8n package';
export const IMPORT_DESCRIPTION =
	BETA_NOTE +
	UPLOAD_NOTE +
	'Set `conflictPolicy` to choose how to handle existing Agents, workflows, and Skills. Use `bindings` to map credentials before automatic matching. Packages with Agents require the Agents module.\n\n' +
	'**Check the result**\n\n' +
	'An HTTP 200 response can include publication failures. Check `agents[].publishing.state` and `workflows[].publishing.state`. The imported definitions stay saved. If a later step fails, check the error for completed Skill and Preference changes before you retry.\n\n' +
	'**Skills and Preferences**\n\n' +
	'Imported Skills are editable copies and receive no updates from external sources. Workflow references inside Skills keep their source IDs. Agent pins keep their original content. See `skills[].snapshots` and `agents[].skillRefs` for imported versions.\n\n' +
	'Personal Preferences belong to you on the destination. An ID that belongs to another user blocks the import. To remove Preferences, list their IDs in `deletedPreferenceIds`.\n\n' +
	IMPORT_SCOPES +
	'\n- Agents require `agent:import` and `agent:read`. Changes can require `agent:create`, `agent:update`, `agent:publish`, or `agent:unpublish`. Archiving or restoring requires `agent:delete`.\n' +
	'- Updating project details requires `project:update`. Creating credentials requires `credential:create`.\n\n' +
	'Your project role must also allow each change.';

export const IMPORT_409_DESCRIPTION =
	'At least one conflict blocks the import. Check `issues` for the affected items and conflict types.';
export const IMPORT_422_DESCRIPTION =
	'Check `issues` for missing dependencies, invalid data, permission limits, or other problems that block the import.';

export const IMPORT_SELECTION_SUMMARY = 'Beta: Import selected workflows, Skills, and Preferences';
export const IMPORT_SELECTION_DESCRIPTION =
	BETA_NOTE +
	UPLOAD_NOTE +
	'Use a project package without Agents. For packages with Agents, use `POST /n8n-packages/import`.\n\n' +
	'Set `selectedProjectId` to one project in the package. n8n creates the project if its ID is missing on this instance. Existing project details stay unchanged.\n\n' +
	'Send ID lists as JSON arrays. Use `selectedWorkflowIds=[]` to import no workflows. n8n merges only the folders on the paths to selected workflows.\n\n' +
	'List items to remove in the deletion lists. With `new-version`, n8n can also archive or restore selected workflows to match the package. Workflow publication follows `match-source`.\n\n' +
	IMPORT_SCOPES;

export const IMPORT_SELECTION_409_DESCRIPTION =
	'At least one conflict blocks the import. For example, a workflow selected for import also appears in `deletedWorkflowIds`.';
export const IMPORT_SELECTION_422_DESCRIPTION = IMPORT_422_DESCRIPTION;
