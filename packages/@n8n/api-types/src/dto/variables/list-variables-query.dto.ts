import '../../openapi-extend';
import { z } from 'zod';

import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

export const GLOBAL_PROJECT_ID_FILTER = 'null';

export class ListVariablesQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
	projectId: z.string().optional().openapi({
		example: 'VmwOO9HeTEj20kxM',
		description:
			'Return only the variables of this project. Use `null` to return only global variables.',
	}),
	state: z.literal('empty').optional().openapi({
		description: 'Use `empty` to return only the variables that have no value',
	}),
}) {}
