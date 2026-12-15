import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class NotifyMigrationOwnersRequestDto extends Z.class({
	workflowIds: z.array(z.string().min(1)).max(ARRAY_MAX_LENGTH).min(1),
}) {}
