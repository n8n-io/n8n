import { AgentJsonConfigBaseSchema, CreateSkillDto, skillScopeSchema } from '@n8n/api-types';
import { z } from 'zod';

import type { SerializedVersionedSkill } from './skill-snapshot.schema';

export const skillIdSchema = AgentJsonConfigBaseSchema.shape.skills.unwrap().element.shape.id;

/**
 * One skill, at its latest saved version: a project skill or an instance skill. Version
 * pins and n8n Assistant availability do not travel in this shape. The versioned shape
 * (format 3) can carry both.
 */
export const serializedSkillSchema = z
	.object({
		id: skillIdSchema,
		scope: skillScopeSchema,
		skill: CreateSkillDto.schema.shape.skill,
		frontmatter: z.record(z.string(), z.unknown()).nullable(),
	})
	.strict();

export type SerializedSkill = z.infer<typeof serializedSkillSchema>;

export type PackageSkill = SerializedSkill | SerializedVersionedSkill;
