import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

export const exportPackageRequestFieldDocs = {
	preferenceIds: {
		description:
			'IDs of saved AI instructions (Preferences) for the instance, your account, or projects you can access. Requires `aiPreference:export`.',
	},
	includePreferences: {
		description:
			'Include all Preferences for the selected team or personal projects. Requires `projectIds`. Defaults to `false`. Use `preferenceIds` for instance and personal Preferences.',
	},
	skillIds: {
		description: 'IDs of project or instance Skills to export. No Agent is required.',
	},
	includeSkills: {
		description:
			'Include all Skills owned by the selected projects. Requires projectIds and Skill read access.',
	},
	agentIds: {
		description: 'IDs of the agents to include. Requires the agents module.',
		example: ['uT9LdQx7rK2MvB4f'],
	},
	workflowIds: {
		description: 'IDs of the workflows to include in the exported package.',
		example: ['2tUt1wbLX592XDdX'],
	},
	folderIds: {
		description:
			'IDs of the folders to include in the exported package. Each folder is exported with its nested folders.',
		example: ['9xKp2mNqRzAbCdEf'],
	},
	projectIds: {
		description:
			'IDs of the projects to include in the exported package. Includes their agents when the agents module is enabled.',
		example: ['Ox8O54VQrmBrb4qL'],
	},
	includeVariableValues: {
		description:
			'Whether values of variables referenced by the exported entities are bundled into the package. When `false`, variables still travel as name/type files and are listed in the package requirements, but no values travel with the package.',
	},
	includeTags: {
		description:
			'Whether tags assigned to the exported workflows are bundled into the package. When `false`, no tag files, tag references, or tag requirements travel with the package.',
	},
	dependencyPolicy: {
		description:
			'Policy for workflow and agent dependencies outside the selected package contents. Includes static workflow references and disabled agent references. `fail` aborts when a required workflow or agent is absent from the package. `include-in-package` adds accessible dependencies recursively. `reference-only` records external requirements without including those definitions. The same policy applies to workflows and agents.',
		example: 'fail' as const,
	},
	versionPolicy: {
		description:
			'Which version of each workflow and agent to export. `latest` (default) exports the current draft. `published-strict` requires a published version. `prefer-published` uses the published version when available and the draft otherwise. `ignore-unpublished` skips unpublished selections. Dependencies that cannot be included cause the export to fail only when `dependencyPolicy` is `fail` or `include-in-package`. With `reference-only`, the export records them as external requirements. The selected version supplies the definition and its references. Workflow names, settings, and tags always use their current values. Agent IDs, names, and MCP availability always use their current values. Skills you select with `skillIds` or `includeSkills` use the latest saved version. When the export uses the published version of an Agent, it includes the exact Skill versions recorded at publication. Agent drafts follow the latest saved Skill versions by default. Enable the Agent and Skill Promotions preview to keep draft pins.',
		example: 'latest' as const,
	},
	credentialExportPolicy: {
		description:
			'Which credential data travels in the package. `expression-values-only` (the default) includes credential fields whose value is an n8n expression (for example `={{ $secrets.apiKey }}`). A literal value travels only when it decides whether another credential field shows and an exported expression sits in that field. This option keeps the credential file structure that older versions of n8n can read. `expressions-and-settings` also includes settings: the values of toggle, dropdown, multi-select and number fields that the credential type declares, that are not password fields, and that hold a valid value for the field. The allowed domains list travels together with its mode. Secrets and other text stay out of the package, and the file lists the names of those fields in `omittedFields`, never their values. Older n8n versions cannot read files with `omittedFields`. `no-values` keeps credential data out of the package entirely, so each credential file carries only its id, name, type and description. The file of a credential that you cannot update carries no values, as with `no-values`.',
		example: 'expression-values-only' as const,
	},
	includeArchived: {
		description:
			'Whether folder exports include archived workflows and project exports include archived workflows and agents. When `false` (default) they are left out. When `true` they travel with `isArchived: true` and are archived on import. Workflows listed in `workflowIds` and agents listed in `agentIds` always export, also when archived.',
		example: false,
	},
} satisfies Record<string, ZodOpenAPIMetadata>;
