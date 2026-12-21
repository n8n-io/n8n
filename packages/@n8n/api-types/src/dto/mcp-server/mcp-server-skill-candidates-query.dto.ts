import { z } from 'zod';

import { Z } from '../../zod-class';

export class McpServerSkillCandidatesQueryDto extends Z.class({
	/** Only skills whose name or description contains this text, in any case. */
	search: z.string().trim().max(128).optional(),
}) {}
