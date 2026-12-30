import { z } from 'zod';

import { Z } from '../../zod-class';
import { paginationSchema } from '../pagination/pagination.dto';

export class ListServiceAccountsQueryDto extends Z.class({
	...paginationSchema,
	/** Part of the name, in any case. An empty value lists all accounts. */
	search: z.string().trim().max(128).optional(),
}) {}
