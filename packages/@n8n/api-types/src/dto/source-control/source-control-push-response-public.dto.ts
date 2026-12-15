import { z } from 'zod';

import { SourceControlledFileSchema } from '../../schemas/source-controlled-file.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class SourceControlPushResponsePublicDto extends Z.class({
	data: z.array(SourceControlledFileSchema).max(ARRAY_MAX_LENGTH),
}) {}
