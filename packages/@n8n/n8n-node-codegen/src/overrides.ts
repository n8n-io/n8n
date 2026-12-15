import type { INodeProperties } from 'n8n-workflow';
import { z } from 'zod/v4';

const fieldsSchema = z.record(z.string(), z.custom<Partial<INodeProperties>>());

const showWhenSchema = z.record(z.string(), z.record(z.string(), z.array(z.string()).min(1)));

const entrySchema = z
	.object({
		exclude: z.string().optional(),
		flatten: z.string().optional(),
		pagination: z.literal('offset').optional(),
		eslintDisable: z.array(z.string()).optional(),
		fields: fieldsSchema.optional(),
		default: z.literal(true).optional(),
		showWhen: showWhenSchema.optional(),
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
