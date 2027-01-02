import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

export const exportPackageRequestFieldDocs = {
	preferenceIds: {
		description:
			'IDs of saved AI instructions (Preferences) to export. You can select instance Preferences, your personal Preferences, and project Preferences you can access.',
	},
	includePreferences: {
		description:
			'Include Preferences from the selected projects. Requires `projectIds`. Use `preferenceIds` for instance and personal Preferences.',
	},
	skillIds: {
		description:
			'Project or instance Skill IDs to export. Each Skill uses its latest saved version.',
	},
	includeSkills: {
		description:
			'Include all Skills in the selected projects. Requires `projectIds` and read access to the Skills.',
	},
	agentIds: {
		description: 'Agent IDs to export. Requires the Agents module.',
		example: ['uT9LdQx7rK2MvB4f'],
	},
	workflowIds: {
		description: 'Workflow IDs to export.',
		example: ['2tUt1wbLX592XDdX'],
	},
	folderIds: {
		description: 'Folder IDs to export, including all subfolders.',
		example: ['9xKp2mNqRzAbCdEf'],
	},
	projectIds: {
		description:
			'Project IDs to export. Projects include their Agents when the Agents module is on.',
		example: ['Ox8O54VQrmBrb4qL'],
	},
	includeVariableValues: {
		description:
			'Include the values of referenced variables. Set to `false` to export only their names and types.',
	},
	includeTags: {
		description: 'Include workflow tags.',
	},
	dependencyPolicy: {
		description:
			'If a required workflow or Agent is missing, `fail` stops the export. `include-in-package` adds all dependencies you can access, including their dependencies. `reference-only` lists them as requirements without exporting them. This includes static workflow references and disabled Agent references.',
		example: 'fail' as const,
	},
	versionPolicy: {
		description:
			'`latest` exports drafts. `published-strict` requires published versions. `prefer-published` uses drafts only when no published version exists. `ignore-unpublished` skips unpublished workflows and Agents.\n\n' +
			'The version determines which dependencies to export. Workflow names, settings, and tags always use their current values, as do Agent names and MCP availability.\n\n' +
			'Skills selected with `skillIds` or `includeSkills` use their latest saved versions. When the export uses a published Agent version, it keeps the Skill versions recorded at publication. Draft Agents follow the latest saved Skill versions unless the Agent and Skill Promotions preview is on.',
		example: 'latest' as const,
	},
	credentialExportPolicy: {
		description:
			"`expression-values-only` exports expressions and any values needed to show those fields. Older versions of n8n can read this credential file structure. `expressions-and-settings` also exports switches, dropdowns, multiple selections, numbers, and allowed domain settings. It excludes secrets and lists omitted fields in `omittedFields`, which older versions of n8n can't read.\n\n" +
			"`no-values` exports only the credential ID, name, type, and description. This also applies to credentials you can't update.",
		example: 'expression-values-only' as const,
	},
	includeArchived: {
		description:
			'Include archived workflows in folders and archived workflows and Agents in projects. They stay archived on import. n8n always exports items you select by ID.',
		example: false,
	},
} satisfies Record<string, ZodOpenAPIMetadata>;
