import '../../openapi-extend';

import { z } from 'zod';

import { includeParentFolderOpenApi } from './workflow-public.openapi';
import { booleanFromString } from '../../schemas/boolean-from-string';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

export class ListWorkflowsQueryDto extends Z.class({
	...publicApiPaginationSchema,
	cursor: z.string().optional(),
	active: booleanFromString.optional(),
	tags: z.string().optional(),
	name: z.string().optional(),
	projectId: z.string().optional(),
<<<<<<< HEAD
	excludePinnedData: booleanFromString.optional().default('false'),
	includeParentFolder: booleanFromString
		.optional()
		.default('false')
		.openapi(includeParentFolderOpenApi),
=======
	excludePinnedData: booleanFromString.prefault('false'),
	includeParentFolder: booleanFromString.prefault('false').openapi(includeParentFolderOpenApi),
	sortBy: sortByValidator,
	sortOrder: sortOrderValidator,
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
}) {}
