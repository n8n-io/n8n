import { AgentJsonConfigBaseSchema, agentSkillSchema, skillScopeSchema } from '@n8n/api-types';
import { z } from 'zod';

export const skillIdSchema = AgentJsonConfigBaseSchema.shape.skills.unwrap().element.shape.id;

/**
 * One skill, at its latest saved version: a project skill or an instance skill. Version
 * pins and n8n Assistant availability do not travel.
 */
export const serializedSkillSchema = z
	.object({
		id: skillIdSchema,
		scope: skillScopeSchema,
<<<<<<< HEAD
		skill: agentSkillSchema.omit({ allowedTools: true }),
		frontmatter: z.record(z.unknown()).nullable(),
=======
		skill: CreateSkillDto.schema.shape.skill,
		frontmatter: z.record(z.string(), z.unknown()).nullable(),
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
	})
	.strict();

export type SerializedSkill = z.infer<typeof serializedSkillSchema>;
