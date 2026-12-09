import { AgentJsonConfigBaseSchema, AgentJsonConfigSchema } from '@n8n/api-types';
import { z } from 'zod';

import { serializedAgentSchema } from './agent.schema';
import { snapshotVersionIdSchema } from './skill-snapshot.schema';
import { skillIdSchema } from './skill.schema';

/** An absent versionId follows current. A present versionId is a portable snapshot identity. */
export const snapshotSkillReferenceSchema = z
	.object({
		type: z.literal('skill'),
		id: skillIdSchema,
		versionId: snapshotVersionIdSchema.optional(),
	})
	.strict();

export const serializedVersionedAgentSchema = serializedAgentSchema.extend({
	config: AgentJsonConfigBaseSchema.extend({
		skills: z.array(snapshotSkillReferenceSchema).optional(),
	})
		// Keep all Agent config checks, including duplicate Skill references and human review.
		.pipe(AgentJsonConfigSchema)
		.nullable(),
});

export type SerializedVersionedAgent = z.infer<typeof serializedVersionedAgentSchema>;
