import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

const skillConflictPolicy =
	'A synced destination Skill always blocks import. `skip` keeps the current content and availability settings. `new-version` applies both from the package. `fail` stops the import if either differs. With `new-version` or `fail`, a new source version can create a local version even if the content matches. This requires `skill:update` for existing Skills. Retries reuse that version.';

const deletionPolicy =
	"`archive` keeps workflows and execution history recoverable. `hard-delete` permanently deletes both. Check `removedWorkflows[].deletion` because a workflow can stay archived if n8n can't delete it immediately.";

export const importPackageRequestFieldDocs = {
	preferenceConflictPolicy: {
		description:
			'If a Preference differs, `fail` (default) stops the import, `skip` keeps the existing content, and `replace` updates it. The source and creator stay the same.',
	},
	deletedPreferenceIds: {
		description:
			'JSON array of destination Preference IDs to delete. The package must include Preferences. Personal Preferences must belong to you. Project Preferences must belong to a destination project.',
	},
	skillIds: {
		description:
			'JSON array of Skill IDs to import directly. Omit to use the package selection or send `[]` to select none. n8n still imports Skills needed by Agents it creates or updates.',
	},
	deletedSkillIds: {
		description:
			"JSON array of destination Skill IDs to delete. You can't delete synced Skills or Skills that are still in use.",
	},
	package: { description: 'Gzip-compressed tar archive (`.n8np`).' },
	projectId: {
		description:
			'Destination project ID for Agents and workflows. Defaults to your personal project. For standalone project Preferences, specify a team or personal project.',
	},
	folderId: {
		description: 'Destination folder ID. Defaults to the project root.',
	},
	credentialMatchingMode: {
		description:
			'`id-only` matches by ID. `name-and-type` requires an exact name and type. `type-only` accepts any credential of the same type.\n\n' +
			'For the last two modes, n8n checks credentials the project owns first, then shared credentials, then global credentials. n8n uses the most recently updated credential in the first group with a match.',
	},
	credentialMissingMode: {
		description:
			'`create-stub` creates an empty credential. `create-with-values` uses available package values or creates an empty credential if none are available. `must-preexist` stops the import if a credential is missing.\n\n' +
			"Creating credentials requires `credential:create`. With `id-only`, multiple projects can't create the same missing credential.\n\n" +
			'Complete the credentials in `credentials.stubbed` and `credentials.incomplete` before publishing affected workflows or Agents.',
	},
	credentialConflictPolicy: {
		description:
			'`keep-existing` leaves credentials unchanged. `overwrite` updates names and expressions for credentials the destination projects own. It can also replace or clear descriptions. It preserves secrets, other settings, arrays, and OAuth connections. It skips managed, end-user, and instance credentials. `fail` returns HTTP 409 if anything would change, even just a description.\n\n' +
			'Both `overwrite` and `fail` require permission to update credentials to compare values, even if they match. Changes also require the `credential:update` API key scope.',
	},
	bindings: {
		type: 'string',
		default: '{}',
		description:
			'Map package credential IDs to destination IDs before automatic matching. Credential types must match. For example, `{"credentials":{"sourceId":"destinationId"}}`.',
	},
	conflictPolicy: {
		description:
			'For existing Agents and workflows, `new-version` saves the imported version, `skip` keeps the existing version, and `fail` stops the import. `new-version` also matches the archive status in the package.\n\n' +
			skillConflictPolicy +
			'\n\nA missing version pinned by an Agent can require `skill:update` even with `skip`. New Skill versions affect all Agents that follow the latest version.',
	},
	publishingPolicy: {
		description:
			'`preserve-published-state` keeps new items unpublished. It republishes updates only if the destination was published and the package includes the published source version.\n\n' +
			'`match-source` publishes the version active on the source. If the package omits that version, publication stays unchanged. If the source has no published version, n8n unpublishes the matching Agent or workflow.\n\n' +
			'`publish-all` publishes imported items. `unpublish-all` keeps new items unpublished and unpublishes updated items. Skipped items keep their status. Archived Agents and workflows stay unpublished.',
	},
	idPolicy: {
		description:
			'New Agents and workflows use their package IDs. Existing matches keep their destination IDs. An ID already in use by another Agent or workflow of the same kind blocks the import.',
	},
	missingNodeTypeMode: {
		description:
			'If a workflow or Agent tool needs an unavailable node type or version, `fail` stops the import. `import-anyway` saves affected Agents and workflows but blocks publication.',
	},
	projectConflictPolicy: {
		description:
			"For a matching project ID, `merge` keeps the project details, `overwrite` updates the supplied details, and `fail` stops the import. Personal projects and team projects you can't update always block the import.\n\n" +
			'This also sets the default for `folderConflictPolicy`. With `overwrite`, check which workflows the import will remove.',
	},
	folderConflictPolicy: {
		description:
			'Defaults to `projectConflictPolicy` for project packages and `merge` otherwise. `merge` reuses matching folders. `fail` stops the import if a folder exists. A folder ID under a different parent or in another project always blocks the import.\n\n' +
			'`overwrite` requires `projectConflictPolicy=overwrite`. It also removes workflows missing from the package at the project root and in package folders. It removes other folders only if empty. Removals require `workflow:delete` or `folder:delete`. See `overwriteDeletionPolicy`.',
	},
	overwriteDeletionPolicy: {
		description: 'Applies when `folderConflictPolicy` is `overwrite`. ' + deletionPolicy,
	},
	dataTableMatchingMode: {
		description: 'Match tables by ID within the destination project, even after a rename.',
	},
	dataTableMissingMode: {
		description:
			'`create` creates an empty table with the package ID and columns. `must-preexist` stops the import if a table is missing. `do-nothing` skips missing tables. The import never copies rows. Existing tables still follow `dataTableSchemaConflictPolicy`.',
	},
	dataTableSchemaConflictPolicy: {
		description:
			'`keep-existing` requires matching column names and types but allows extra destination columns. `fail` rejects any difference.\n\n' +
			'`overwrite` changes the table for all workflows that use it. Removing a column or changing its type deletes its values. Rows and other columns stay intact. Renaming a column preserves its values if the package includes column IDs.\n\n' +
			'`overwrite-non-destructive` stops the import before it removes a column or changes its type. Check `overwriteChanges` for proposed changes. Updating tables requires `dataTable:update`.',
	},
	variableMissingMode: {
		description:
			'n8n checks the destination project first, then global variables. If a variable is missing, `create-with-value` uses the package value or an empty string. `create-stub` always creates an empty variable. `do-nothing` reports the name in `variables.missing`. `must-preexist` stops the import. Creating variables requires a license that supports variables and `variable:create`.',
	},
	variableConflictPolicy: {
		description:
			'When the package supplies a different value, `keep-existing` keeps the current value, `fail` returns HTTP 409, and `overwrite` replaces it, even if the current value is empty.\n\n' +
			'Overwriting a global variable affects every project that uses it. If projects would overwrite the same variable with different values, the import returns HTTP 409. Create project variables or import the projects separately.\n\n' +
			'Updates require a license that supports variables, the `variable:update` API key scope, and permission to update the project or global variable.',
	},
	variableParentPolicy: {
		description:
			"Create missing variables in the destination project (`project`, default) or globally (`global`). Omit this field for project packages, which keep each variable's original scope.",
	},
	skillParentPolicy: {
		description:
			"Import Skills into the destination project (`project`, default) or the instance (`global`). Omit this field for project packages, which keep each Skill's original scope.",
	},
	tagMissingMode: {
		description:
			'If a tag ID is missing, `create` adds a global tag with the package ID and name. This requires `tag:create`. `do-nothing` omits the tag and lists it in `tags.skipped`.',
	},
	tagConflictPolicy: {
		description:
			'If a tag ID or name conflicts, `skip` omits the tag and `fail` returns HTTP 409. `rename` uses the package name for a matching ID or the package ID for a matching name. It keeps existing tag assignments and requires `tag:update`. If the ID and name match different tags, the import stops.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const importPackageSelectionRequestFieldDocs = {
	selectedPreferenceIds: {
		description:
			'JSON array of Preference IDs to import. Project Preferences must belong to `selectedProjectId`. Omit to skip Preferences.',
	},
	selectedSkillIds: {
		description: 'JSON array of source Skill IDs to import. Omit to skip Skills.',
	},
	deletedSkillIds: {
		description: importPackageRequestFieldDocs.deletedSkillIds.description,
	},
	selectedProjectId: {
		description: 'Project ID in the package. The destination uses the same ID.',
	},
	selectedWorkflowIds: {
		type: 'string',
		description:
			'JSON array of workflow IDs in `selectedProjectId`, such as `["wf-1","wf-2"]`. n8n ignores IDs from other projects. Send `[]` to import no workflows.',
	},
	deletedWorkflowIds: {
		type: 'string',
		description:
			"JSON array of destination workflow IDs to remove. Requires `workflow:delete`. Including a selected workflow's destination ID stops the entire import, even with `skip`. n8n ignores other missing IDs.",
	},
	conflictPolicy: {
		description:
			'For matching workflows, `new-version` saves a new version, `skip` keeps the existing version, and `fail` stops the import. Changing archive status requires `workflow:delete`.\n\n' +
			skillConflictPolicy,
	},
	idPolicy: {
		description:
			'New workflows use package IDs. Existing matches keep their destination IDs. An ID already in use by another workflow blocks the import.',
	},
	overwriteDeletionPolicy: {
		description: 'Applies to `deletedWorkflowIds`. ' + deletionPolicy,
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;
