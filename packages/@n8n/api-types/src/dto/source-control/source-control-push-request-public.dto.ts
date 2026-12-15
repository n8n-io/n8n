import { z } from 'zod';

import { SourceControlledFileSchema } from '../../schemas/source-controlled-file.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const PushFileSelectorSchema = z.object({
	id: z.string().min(1),
	type: SourceControlledFileSchema.shape.type,
});

export class SourceControlPushRequestPublicDto extends Z.class({
	commitMessage: z.string().trim().min(1).max(1000),
	fileNames: z.array(PushFileSelectorSchema).max(ARRAY_MAX_LENGTH).min(1),
	force: z.boolean().optional(),
}) {}
