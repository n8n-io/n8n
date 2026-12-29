import { z } from 'zod';

import { DEPENDENCY_RESOURCE_TYPES } from '../../schemas/dependency.schema';
import { Z } from '../../zod-class';

export class GetResourceDependencyCountsDto extends Z.class({
	resourceIds: z.array(z.string()).min(1).max(100),
	resourceType: z.enum(DEPENDENCY_RESOURCE_TYPES),
}) {}
