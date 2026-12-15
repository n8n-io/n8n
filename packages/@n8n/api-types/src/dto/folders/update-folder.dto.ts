import { z } from 'zod';

import { folderNameSchema, folderIdSchema } from '../../schemas/folder.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class UpdateFolderDto extends Z.class(
	{
		name: folderNameSchema.optional(),
		tagIds: z.array(z.string().max(24)).max(ARRAY_MAX_LENGTH).optional(),
		parentFolderId: folderIdSchema.optional(),
	},
	{ strict: true },
) {}
