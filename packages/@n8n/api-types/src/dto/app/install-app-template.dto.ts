import { appNameSchema, appNamespaceSchema } from '../../schemas/app.schema';
import { Z } from '../../zod-class';

/** Both fields are optional. The template provides a name, and n8n derives a free namespace. */
export class InstallAppTemplateDto extends Z.class(
	{
		name: appNameSchema.optional(),
		namespace: appNamespaceSchema.optional(),
	},
	{ strict: true },
) {}
