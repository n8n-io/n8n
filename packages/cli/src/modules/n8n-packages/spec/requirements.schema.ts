import {
	customFieldAppliesToSchema,
	customFieldKeySchema,
	customFieldLabelSchema,
	customFieldOptionLabelSchema,
	customFieldTypeSchema,
	packageRequirementConsumerSchema,
} from '@n8n/api-types';
import { z } from 'zod';

const requirementUsage = {
	usedBy: z.array(packageRequirementConsumerSchema).min(1),
};

export const packageCredentialRequirementSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1).optional(),
		type: z.string().min(1).optional(),
		...requirementUsage,
	})
	.superRefine((credential, ctx) => {
		if (!credential.usedBy.some(({ kind }) => kind === 'workflow')) return;
		for (const field of ['name', 'type'] as const) {
			if (credential[field] === undefined) {
				ctx.addIssue({
					code: 'custom',
					path: [field],
					message: `Credential ${field} is required for workflow consumers`,
				});
			}
		}
	});

export const packageDataTableRequirementSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	...requirementUsage,
});

// `name` is best-effort: a `reference-only` export lists workflows that are
// not in the package, and their name may not be resolvable by the exporting
// user — the id alone identifies the requirement.
export const packageWorkflowRequirementSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1).optional(),
	...requirementUsage,
});

export const packageAgentRequirementSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1).optional(),
	...requirementUsage,
});

export const packageTagRequirementSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	usedBy: z.array(packageRequirementConsumerSchema.extend({ kind: z.literal('workflow') })).min(1),
});

// Identity is the definition `key`. Options carry only the labels that packaged values use.
// The fields use the definition DTO schemas, so that an import can create each definition.
export const packageCustomFieldRequirementSchema = z.object({
	key: customFieldKeySchema,
	label: customFieldLabelSchema,
	type: customFieldTypeSchema,
	required: z.boolean(),
	appliesTo: customFieldAppliesToSchema,
	options: z.array(customFieldOptionLabelSchema),
	...requirementUsage,
});

/** A definition in `custom-fields.json`. `options` holds all preset options of the definition. */
export const packageCustomFieldDefinitionSchema = packageCustomFieldRequirementSchema.omit({
	usedBy: true,
});

// Node types used by packaged workflows and Agents, folded into unique
// `(type, typeVersion)` pairs. Informational/derived only: import re-derives
// node type usage from workflow content and never trusts this section.
export const packageNodeTypeRequirementSchema = z.object({
	type: z.string().min(1),
	// `finite()`: JSON like `1e999` parses to Infinity (mirrors the workflow node schema).
	typeVersion: z.number(),
	...requirementUsage,
});

// Variables are keyed by name, not id: a `$vars.<name>` reference resolves
// project-scope-first then global at runtime, so one requirement may be
// satisfied by different rows on different instances — no single portable id
// can travel with it. The requirement states only that the name must exist;
// any value the package carries travels in the bundled variable file.
export const packageVariableRequirementSchema = z.object({
	name: z.string().min(1),
	...requirementUsage,
});

function assertNoDuplicateKey<T>(
	entries: T[] | undefined,
	keyOf: (entry: T) => string,
	label: string,
	ctx: z.RefinementCtx,
) {
	if (!entries) return;
	const seen = new Set<string>();
	for (const entry of entries) {
		const key = keyOf(entry);
		if (seen.has(key)) {
			ctx.addIssue({
				code: 'custom',
				message: `Duplicate ${label}: ${key}`,
			});
		}
		seen.add(key);
	}
}

export const packageRequirementsSchema = z.object({
	credentials: z
		.array(packageCredentialRequirementSchema)
		.optional()
		.superRefine((credentials, ctx) =>
			assertNoDuplicateKey(credentials, ({ id }) => id, 'credential id', ctx),
		),
	dataTables: z
		.array(packageDataTableRequirementSchema)
		.optional()
		.superRefine((dataTables, ctx) =>
			assertNoDuplicateKey(dataTables, ({ id }) => id, 'data table id', ctx),
		),
	workflows: z
		.array(packageWorkflowRequirementSchema)
		.optional()
		.superRefine((workflows, ctx) =>
			assertNoDuplicateKey(workflows, ({ id }) => id, 'workflow id', ctx),
		),
	agents: z
		.array(packageAgentRequirementSchema)
		.optional()
		.superRefine((agents, ctx) => assertNoDuplicateKey(agents, ({ id }) => id, 'Agent id', ctx)),
	variables: z
		.array(packageVariableRequirementSchema)
		.optional()
		.superRefine((variables, ctx) =>
			assertNoDuplicateKey(variables, ({ name }) => name, 'variable name', ctx),
		),
	tags: z
		.array(packageTagRequirementSchema)
		.optional()
		.superRefine((tags, ctx) => assertNoDuplicateKey(tags, ({ id }) => id, 'tag id', ctx)),
	customFields: z
		.array(packageCustomFieldRequirementSchema)
		.optional()
		.superRefine((fields, ctx) =>
			assertNoDuplicateKey(fields, ({ key }) => key, 'custom field key', ctx),
		),
	nodeTypes: z
		.array(packageNodeTypeRequirementSchema)
		.optional()
		.superRefine((nodeTypes, ctx) =>
			assertNoDuplicateKey(
				nodeTypes,
				({ type, typeVersion }) => `${type}@${typeVersion}`,
				'node type',
				ctx,
			),
		),
});

export type PackageRequirementConsumer = z.infer<typeof packageRequirementConsumerSchema>;
export type PackageCredentialRequirement = z.infer<typeof packageCredentialRequirementSchema>;
export type PackageDataTableRequirement = z.infer<typeof packageDataTableRequirementSchema>;
export type PackageWorkflowRequirement = z.infer<typeof packageWorkflowRequirementSchema>;
export type PackageAgentRequirement = z.infer<typeof packageAgentRequirementSchema>;
export type PackageTagRequirement = z.infer<typeof packageTagRequirementSchema>;
export type PackageVariableRequirement = z.infer<typeof packageVariableRequirementSchema>;
export const packageCustomFieldDefinitionsSchema = z
	.array(packageCustomFieldDefinitionSchema)
	.superRefine((fields, ctx) =>
		assertNoDuplicateKey(fields, ({ key }) => key, 'custom field key', ctx),
	);

export type PackageCustomFieldRequirement = z.infer<typeof packageCustomFieldRequirementSchema>;
export type PackageCustomFieldDefinition = z.infer<typeof packageCustomFieldDefinitionSchema>;
export type PackageNodeTypeRequirement = z.infer<typeof packageNodeTypeRequirementSchema>;
export type PackageRequirements = z.infer<typeof packageRequirementsSchema>;
