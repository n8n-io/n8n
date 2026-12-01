import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

import { hiddenFromSpec } from '../openapi-hidden';

export const exportPackageRequestFieldDocs = {
	preferenceIds: {
		description:
			'Preference IDs to export. Personal Preferences must belong to the caller. Project Preferences can belong to team or personal projects and require project access. Requires aiPreference:export.',
	},
	includePreferences: {
		description:
			'Include the Preferences of selected team or personal projects. Requires projectIds. Defaults to false. Instance and user-scoped Preferences require explicit preferenceIds. Requires package format 2 support on the destination.',
	},
	skillIds: {
		description:
			'Project or instance Skill IDs to export at their latest saved version. No Agent is required.',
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
			'Which version of each workflow and agent travels in the package. `latest` exports the current draft. `published-strict` requires a published version. `prefer-published` uses the published version when available and the draft otherwise. `ignore-unpublished` skips unpublished selections. Dependencies that cannot be included cause the export to fail only when `dependencyPolicy` is `fail` or `include-in-package`. With `reference-only`, the export records them as external requirements. The selected version supplies the definition and its references. Workflow names, settings, and tags always use their current values. Agent IDs, names, and MCP availability always use their current values. Skills have no published versions. The package always contains the latest saved version of each skill, also under `published-strict`. The package does not pin skill versions.',
		example: 'latest' as const,
	},
	credentialExportPolicy: {
		description:
			'Which credential data travels in the package. `expression-values-only` (the default) includes credential fields whose value is an n8n expression (for example `={{ $secrets.apiKey }}`). A literal value travels only when it decides whether another credential field shows and an exported expression sits in that field. Packages that use it stay readable by older n8n versions. `expressions-and-settings` also includes settings: the values of toggle, dropdown, multi-select and number fields that the credential type declares, that are not password fields, and that hold a valid value for the field. The allowed domains list travels together with its mode. Secrets and other text stay out of the package, and the file lists the names of those fields in `omittedFields`, never their values. Older n8n versions cannot read files with `omittedFields`. `no-values` keeps credential data out of the package entirely, so each credential file carries only its id, name, type and description.',
		example: 'expression-values-only' as const,
	},
	includeArchived: {
		description:
			'Whether folder exports include archived workflows and project exports include archived workflows and agents. When `false` (default) they are left out. When `true` they travel with `isArchived: true` and are archived on import. Workflows listed in `workflowIds` and agents listed in `agentIds` always export, also when archived.',
		example: false,
	},
	// Hidden until the owner feature is public (LHO-152).
	includeUserReferences: hiddenFromSpec({
		description:
			'Whether the package includes references to n8n users. A user reference identifies a person by email address. Today the package includes the email address of the owner of each exported workflow and agent, and the importing instance uses it to set the owner. The package never includes user accounts. The default is `false`, because an email address is personal data. Promotions always include user references.',
		example: false,
	}),
} satisfies Record<string, ZodOpenAPIMetadata>;
