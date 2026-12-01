import { appAuthInputSchema, appNameSchema, appNamespaceSchema } from '../../schemas/app.schema';
import { Z } from '../../zod-class';

export class UpdateAppDto extends Z.class(
	{
		name: appNameSchema.optional(),
		namespace: appNamespaceSchema.optional(),
		auth: appAuthInputSchema.optional(),
	},
	{ strict: true },
) {}
