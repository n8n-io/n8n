import { knowledgeStorageLimitMetaSchema } from '../knowledge-storage-limit.schema';

describe('knowledgeStorageLimitMetaSchema', () => {
	it.each([
		{ limit: 'storage', scope: 'collection', limitBytes: 100 },
		{ limit: 'storage', scope: 'agent', limitBytes: 100, requiredBytes: 20, availableBytes: 10 },
		{ limit: 'storage', scope: 'agentOverLimit', limitBytes: 100, usedBytes: 120 },
		{
			limit: 'storage',
			scope: 'agents',
			limitBytes: 100,
			agents: [{ id: 'a', name: 'Alpha', projectId: 'p', usedBytes: 95 }],
		},
	])('accepts the $scope refusal', (meta) => {
		expect(knowledgeStorageLimitMetaSchema.safeParse(meta).success).toBe(true);
	});

	it.each([
		{ name: 'the meta of another error', meta: { validationError: true } },
		{ name: 'an unknown scope', meta: { limit: 'storage', scope: 'project', limitBytes: 100 } },
		{
			name: 'an agent refusal without its sizes',
			meta: { limit: 'storage', scope: 'agent', limitBytes: 100 },
		},
		{
			name: 'an over-limit refusal without the used size',
			meta: { limit: 'storage', scope: 'agentOverLimit', limitBytes: 100 },
		},
	])('rejects $name', ({ meta }) => {
		expect(knowledgeStorageLimitMetaSchema.safeParse(meta).success).toBe(false);
	});
});
