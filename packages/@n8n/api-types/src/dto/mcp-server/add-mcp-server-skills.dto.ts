import { z } from 'zod';

import { MCP_SERVER_SKILLS_MAX_COUNT } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerSkillsDto extends Z.class(
	{
		/** Skill ids are at most 36 characters, as in the skill table. */
		skillIds: z.array(z.string().min(1).max(36)).min(1).max(MCP_SERVER_SKILLS_MAX_COUNT),
	},
	{ strict: true },
) {}
