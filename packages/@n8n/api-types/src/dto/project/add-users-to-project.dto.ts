import { z } from 'zod';

import { projectRelationSchema } from '../../schemas/project.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class AddUsersToProjectDto extends Z.class({
	relations: z.array(projectRelationSchema).max(ARRAY_MAX_LENGTH).min(1),
}) {}
