import { AgentJsonConfigBaseSchema, AgentJsonConfigSchema } from '@n8n/api-types';
import { z } from 'zod';

import { serializedAgentSchema } from './agent.schema';
import { snapshotVersionIdSchema } from './skill-snapshot.schema';
import { skillIdSchema } from './skill.schema';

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
		.pipe(AgentJsonConfigSchema)
		.nullable(),
});

export type SerializedVersionedAgent = z.infer<typeof serializedVersionedAgentSchema>;
