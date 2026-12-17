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
	// Not `.pipe()`: zod 4 types reject it because the output of the first schema holds the defaults
	// that the input of the second schema leaves optional.
	config: AgentJsonConfigBaseSchema.extend({
		skills: z.array(snapshotSkillReferenceSchema).optional(),
	})
		.transform((config, ctx) => {
			const result = AgentJsonConfigSchema.safeParse(config);
			if (result.success) return result.data;
			for (const issue of result.error.issues) ctx.addIssue({ ...issue });
			return z.NEVER;
		})
		.nullable(),
});

export type SerializedVersionedAgent = z.infer<typeof serializedVersionedAgentSchema>;
