import type { INodeProperties } from 'n8n-workflow';
import { z } from 'zod/v4';

const fieldsSchema = z.record(z.string(), z.custom<Partial<INodeProperties>>());

const entrySchema = z
	.object({
		exclude: z.string().optional(),
		summary: z.string().trim().min(1).optional(),
		flatten: z.string().optional(),
		pagination: z.literal('offset').optional(),
		splitItems: z.union([z.literal(true), z.array(z.string()).min(1)]).optional(),
		topLevel: z.array(z.string()).optional(),
		eslintDisable: z.array(z.string()).optional(),
		fields: fieldsSchema.optional(),
		omitFields: z.array(z.string()).optional(),
		default: z.literal(true).optional(),
	})
	.strict();

const overridesSchema = z
	.object({ '*': z.object({ fields: fieldsSchema }).strict().optional() })
	.catchall(entrySchema);

export const overridesModuleSchema = z.object({
	overrides: overridesSchema,
	defaultResource: z.string().optional(),
});

export type OverridesEntry = z.infer<typeof entrySchema>;

export type Overrides = z.infer<typeof overridesSchema>;
