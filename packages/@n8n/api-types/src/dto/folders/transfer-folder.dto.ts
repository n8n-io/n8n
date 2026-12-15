import { z } from 'zod';

import { folderIdSchema } from '../../schemas/folder.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class TransferFolderBodyDto extends Z.class({
	destinationProjectId: z.string(),
	shareCredentials: z.array(z.string()).max(ARRAY_MAX_LENGTH).optional(),
	destinationParentFolderId: folderIdSchema,
}) {}
