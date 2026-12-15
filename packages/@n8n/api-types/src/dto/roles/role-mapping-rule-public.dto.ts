import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const roleMappingRulePublicSchema = z.object({
	id: z.string(),
	expression: z.string(),
	role: z.string(),
	type: z.enum(['instance', 'project']),
	order: z.number().int(),
	projectIds: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});

export class RoleMappingRulePublicDto extends Z.class(roleMappingRulePublicSchema.shape) {}

export class RoleMappingRuleListPublicDto extends Z.class({
	data: z.array(roleMappingRulePublicSchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
}) {}

export class RoleMappingRuleListQueryPublicDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
	type: z.enum(['instance', 'project']).optional(),
}) {}
