import { GROUP_DESCRIPTION_MAX_LENGTH } from 'n8n-workflow';
import type { IPinData, IConnections, INode, IWorkflowSettings } from 'n8n-workflow';
import { z } from 'zod';

import { invalidTypeError } from '../../utils/invalid-type-error';

export const WORKFLOW_NAME_MAX_LENGTH = 128;

/** Maximum allowed size for pinned data in bytes (12 MB) */
export const MAX_PINNED_DATA_SIZE = 1024 * 1024 * 12;

/** Maximum allowed workflow size in bytes (16 MB) */
export const MAX_WORKFLOW_SIZE = 1024 * 1024 * 16;

/** Expected maximum workflow request metadata (i.e. headers) size in bytes (~2 KB) */
export const MAX_EXPECTED_REQUEST_SIZE = 2048;

export const workflowNameSchema = z
	.string()
	.min(1, { message: 'Workflow name is required' })
	.max(WORKFLOW_NAME_MAX_LENGTH, {
		message: `Workflow name must be ${WORKFLOW_NAME_MAX_LENGTH} characters or less`,
	});

export const workflowDescriptionSchema = z.string().nullable();

// Use z.custom() with type predicates for better type safety
export const workflowNodesSchema = z.custom<INode[]>((val) => Array.isArray(val), {
	message: 'Nodes must be an array',
});

export const workflowConnectionsSchema = z.custom<IConnections>(
	(val) => typeof val === 'object' && val !== null && !Array.isArray(val),
	{
		message: 'Connections must be an object',
	},
);

const customTelemetryTagSchema = z.strictObject(
	{
		key: z
			.string({ error: invalidTypeError('Key must be a string') })
			.refine((key) => key.trim().length > 0, { message: 'Key must not be empty' }),
		value: z.string({ error: invalidTypeError('Value must be a string') }),
	},
	{
		error: (issue) =>
			issue.code === 'unrecognized_keys'
				? 'Custom span attribute must only include key and value'
				: invalidTypeError('Custom span attribute must be an object')(issue),
	},
);

const customTelemetryTagsSchema = z
	.array(customTelemetryTagSchema, {
		error: invalidTypeError('Custom span attributes must be an array'),
	})
	.refine(
		(tags) => {
			const trimmedKeys = tags.map((tag) => tag.key.trim());
			return trimmedKeys.length === new Set(trimmedKeys).size;
		},
		{ message: 'Duplicate keys are not allowed in custom span attributes' },
	);

export const MAX_REDACTION_RULES = 50;
export const MAX_REDACTION_RULE_VALUE_LENGTH = 200;

/** True when the regex source compiles and does not match empty text. */
const isUsablePattern = (source: string) => {
	try {
		return !new RegExp(source).test('');
	} catch {
		return false;
	}
};

const redactionRuleSchema = z
	.object({
		kind: z.enum(['fieldName', 'pattern']),
		value: z.string().trim().min(1).max(MAX_REDACTION_RULE_VALUE_LENGTH),
	})
	.refine(({ kind, value }) => kind !== 'pattern' || isUsablePattern(value), {
		message: 'Redaction pattern must be a valid regular expression that does not match empty text',
	});

export const redactionRulesSchema = z
	.array(redactionRuleSchema)
	.max(MAX_REDACTION_RULES)
	.refine(
		(rules) => {
			const patterns = rules.filter((rule) => rule.kind === 'pattern');
			// Patterns that are valid alone can be invalid together, e.g. with the same group name.
			return (
				patterns.length === 0 ||
				isUsablePattern(patterns.map((rule) => `(?:${rule.value})`).join('|'))
			);
		},
		{ message: 'Redaction patterns cannot be combined into one regular expression' },
	);

export const workflowSettingsSchema: z.ZodType<IWorkflowSettings | null> = z
	.object({
		customTelemetryTags: customTelemetryTagsSchema.optional(),
		redactionRules: redactionRulesSchema.optional(),
		redactionRulesManual: z.boolean().optional(),
	})
	.loose()
	.nullable();

// Pin data is a record of node names to their pinned execution data
export const workflowPinDataSchema = z.custom<IPinData | null>(
	(val) => val === null || (typeof val === 'object' && val !== null && !Array.isArray(val)),
	{
		message: 'Pin data must be an object or null',
	},
);

export const workflowMetaSchema = z.record(z.string(), z.unknown()).nullable();

const workflowGroupSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	nodeIds: z.array(z.string().min(1)),
	description: z
		.string()
		.max(GROUP_DESCRIPTION_MAX_LENGTH, {
			message: `Group description must be ${GROUP_DESCRIPTION_MAX_LENGTH} characters or less`,
		})
		.optional(),
});

export const workflowNodeGroupsSchema = z.array(workflowGroupSchema);

/**
 * Base workflow shape containing fields shared between Create and Update DTOs.
 */
export const baseWorkflowShape = {
	// Core workflow data
	name: workflowNameSchema,
	description: workflowDescriptionSchema.optional(),
	nodes: workflowNodesSchema,
	connections: workflowConnectionsSchema,

	// Optional workflow configuration
	settings: workflowSettingsSchema.optional(),
	// `staticData` is deliberately absent: it is backend-owned state (poll cursors,
	// third-party webhook registrations) written by the execution engine, so these DTOs
	// drop it rather than let a client set it. The public API still accepts it as a
	// documented field — see `workflowEntityWriteFields`.
	meta: workflowMetaSchema.optional(),
	pinData: workflowPinDataSchema.optional(),
	nodeGroups: workflowNodeGroupsSchema.optional(),
	hash: z.string().optional(),

	// Folder organization.
	// `parentFolder` (the relation object) is intentionally NOT accepted as input: workflow
	// placement is controlled solely via `parentFolderId`, which is validated against the target
	// project. Any `parentFolder` a client sends is stripped by this schema and never
	// mass-assigned — the workflow entity is built from an allowlist (workflow-entity-mapper.ts).
	parentFolderId: z.string().optional(),

	// Tags
	tags: z
		// Accept either array of tag IDs (strings) or array of tag objects ({ id, name }) for backwards compatibility
		.union([z.array(z.string()), z.array(z.object({ id: z.string(), name: z.string() }))])
		.transform((val): string[] => {
			// If array of objects, extract just the ids
			if (val.length > 0 && typeof val[0] === 'object' && 'id' in val[0]) {
				return (val as Array<{ id: string; name: string }>).map((tag) => tag.id);
			}
			return val as string[];
		})
		.optional(),

	// UI context and builder metadata
	uiContext: z.string().optional(),
	aiBuilderAssisted: z.boolean().optional(),

	// Version control
	expectedChecksum: z.string().optional(),
	autosaved: z.boolean().optional(),
} as const;
