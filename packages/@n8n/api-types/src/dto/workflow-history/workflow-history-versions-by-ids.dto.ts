import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class WorkflowHistoryVersionsByIdsDto extends Z.class({
	versionIds: z.array(z.string()).max(ARRAY_MAX_LENGTH),
}) {}
