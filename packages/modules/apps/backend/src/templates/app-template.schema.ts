import {
	appBindingKeySchema,
	appDataTablePermissionSchema,
	appNameSchema,
	appNamespaceSchema,
	appTemplateSummarySchema,
	CreateDataTableDto,
} from '@n8n/api-types';
import { z } from 'zod';

/** A template-local name for a table or workflow. Bindings and placeholders use it instead of an ID. */
export const appTemplateRefSchema = z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/);

const dataTableSchema = CreateDataTableDto.schema
	.pick({ name: true, columns: true })
	.extend({ ref: appTemplateRefSchema })
	.strict();

const workflowSchema = z.object({ ref: appTemplateRefSchema }).strict();

const bindingSchema = z.discriminatedUnion('kind', [
	z
		.object({ key: appBindingKeySchema, kind: z.literal('workflow'), ref: appTemplateRefSchema })
		.strict(),
	z
		.object({
			key: appBindingKeySchema,
			kind: z.literal('dataTable'),
			ref: appTemplateRefSchema,
			permissions: z.array(appDataTablePermissionSchema).min(1),
		})
		.strict(),
]);

export const appTemplateManifestSchema = z
	.object({
		id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
		name: appNameSchema,
		description: z.string().min(1).max(300),
		category: appTemplateSummarySchema.shape.category,
		// Leaves room for the suffix "-xxxxxx" that the installer adds.
		defaultNamespace: appNamespaceSchema.max(47),
		dataTables: z.array(dataTableSchema),
		workflows: z.array(workflowSchema),
		bindings: z.array(bindingSchema),
	})
	.strict();

export type AppTemplateManifest = z.infer<typeof appTemplateManifestSchema>;
export type AppTemplateBindingSpec = AppTemplateManifest['bindings'][number];
