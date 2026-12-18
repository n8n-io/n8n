import { z } from 'zod';

import { Z } from '../../zod-class';

/**
 * Query of `GET /{node,credential}-type-policies/project-access`. A query parameter, not a path
 * parameter, because node type names can contain `/`.
 */
export class TypeProjectAccessQueryDto extends Z.class({
	name: z.string().min(1).max(255),
}) {}
