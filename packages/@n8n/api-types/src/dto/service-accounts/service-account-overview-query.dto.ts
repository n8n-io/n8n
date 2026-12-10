import { z } from 'zod';

import { paginationSchema } from '../pagination/pagination.dto';
import { Z } from '../../zod-class';

export class ServiceAccountOverviewQueryDto extends Z.class({
	...paginationSchema,
	/** Matches the account name, case ignored. */
	search: z.string().trim().max(100).optional(),
}) {}
