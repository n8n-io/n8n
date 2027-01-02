import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

export const roleRequestFieldDocs = {
	displayName: { description: 'Name of the role', example: 'Workflow reviewer' },
	description: {
		description: 'Description of the role',
		example: 'Can read workflows and executions',
	},
	roleType: {
		description:
			'Type of the role. A `global` role applies to the whole instance. A `project` role applies to the projects where a user has it.',
		example: 'project',
	},
	scopes: {
		description: 'Scopes that the role grants',
		example: ['workflow:read', 'execution:read'] as string[],
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const roleUpdateFieldDocs = {
	...roleRequestFieldDocs,
	scopes: {
		...roleRequestFieldDocs.scopes,
		description: 'Scopes that the role grants. This list replaces the current scopes of the role.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const roleQueryFieldDocs = {
	withUsageCount: {
		description: 'Whether to include how many users and projects use each role',
	},
	reassignRoleSlug: {
		description:
			'Slug of the global role that the users of the deleted role get. It applies only to a global role, and the API key needs the `role:manage` and `user:changeRole` scopes.',
		example: 'global:member',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;
