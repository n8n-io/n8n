import '../../openapi-extend';
import { z } from 'zod';

import { Z } from '../../zod-class';
import { tagPublicSchema } from '../tag/tag-public.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export class TagIdsPublicDto extends Z.array(
	z.object({ id: z.string().openapi({ example: '2tUt1wbLX592XDdX' }) }).strict(),
	{ max: ARRAY_MAX_LENGTH },
) {}

export class WorkflowTagsPublicDto extends Z.array(tagPublicSchema, { max: ARRAY_MAX_LENGTH }) {}
