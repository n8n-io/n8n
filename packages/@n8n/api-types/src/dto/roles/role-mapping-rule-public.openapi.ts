import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

export const roleMappingRuleFieldDocs = {
	expression: {
		description:
			'Condition for a user to get the role. Write it as an n8n expression in double braces. `$claims` contains the claims from the identity provider.',
		example: "{{ $claims.groups.includes('admins') }}",
	},
	role: {
		description:
			'Slug of the role that the rule assigns. An `instance` rule needs a global role. A `project` rule needs a project role.',
		example: 'global:member',
	},
	type: {
		description:
			'Type of the rule. An `instance` rule assigns a global role. A `project` rule assigns a project role in the projects of the rule.',
		example: 'instance',
	},
	order: {
		description:
			'Position of the rule among the rules of the same type. The first position is 0. Without a position, the rule goes to the end.',
		example: 0,
	},
	projectIds: {
		description:
			'IDs of the projects where the rule assigns the role. Required for a `project` rule. Not allowed for an `instance` rule.',
		example: ['VmwOO9HeTEj20kxM'] as string[],
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const roleMappingRuleUpdateFieldDocs = {
	projectIds: {
		...roleMappingRuleFieldDocs.projectIds,
		description:
			'IDs of the projects where the rule assigns the role. This list replaces the current projects of the rule. Not allowed for an `instance` rule.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const roleMappingRuleQueryFieldDocs = {
	type: { description: 'Return only the rules of this type' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const moveRoleMappingRuleFieldDocs = {
	targetIndex: {
		description:
			'New position of the rule among the rules of the same type. The first position is 0. A position after the last rule moves the rule to the end.',
		example: 0,
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;
