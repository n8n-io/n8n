import { z } from 'zod';

const storageLimit = { limit: z.literal('storage'), limitBytes: z.number() };

/** An agent that a collection upload puts over its limit. `usedBytes` is before the upload. */
export const knowledgeStorageLimitAgentSchema = z.object({
	id: z.string(),
	name: z.string(),
	projectId: z.string(),
	usedBytes: z.number(),
});
export type KnowledgeStorageLimitAgent = z.infer<typeof knowledgeStorageLimitAgentSchema>;

/**
 * The `meta` of the error that the server answers when a change to knowledge would
 * go over a storage limit. The editor parses it to show the right message.
 */
export const knowledgeStorageLimitMetaSchema = z.discriminatedUnion('scope', [
	z.object({ ...storageLimit, scope: z.literal('collection') }),
	z.object({
		...storageLimit,
		scope: z.literal('agent'),
		requiredBytes: z.number(),
		availableBytes: z.number(),
	}),
	z.object({
		...storageLimit,
		scope: z.literal('agentOverLimit'),
		usedBytes: z.number(),
	}),
	z.object({
		...storageLimit,
		scope: z.literal('agents'),
		agents: z.array(knowledgeStorageLimitAgentSchema),
	}),
]);
export type KnowledgeStorageLimitMeta = z.infer<typeof knowledgeStorageLimitMetaSchema>;
