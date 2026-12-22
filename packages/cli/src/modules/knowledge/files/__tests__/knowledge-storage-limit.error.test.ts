import {
	agentOverStorageLimitError,
	agentsStorageLimitError,
	agentStorageLimitError,
	collectionStorageLimitError,
	KnowledgeStorageLimitError,
	knowledgeOffOverLimitMessage,
} from '../knowledge-storage-limit.error';

const MB = 1024 * 1024;
const limitBytes = 1536 * MB;

describe('KnowledgeStorageLimitError', () => {
	it('is a 400 response with the structured data in meta', () => {
		const error = collectionStorageLimitError(limitBytes);

		expect(error).toBeInstanceOf(KnowledgeStorageLimitError);
		expect(error.httpStatusCode).toBe(400);
		expect(error.meta).toEqual({ limit: 'storage', scope: 'collection', limitBytes });
		expect(error.message).toBe(
			"Collection limit reached. The total size can't be larger than 1.5 GB.",
		);
	});

	describe('agentStorageLimitError', () => {
		it('states what the files need and what is left of the configured limit', () => {
			const error = agentStorageLimitError({
				limitBytes,
				usedBytes: limitBytes - 100 * MB,
				requiredBytes: 200 * MB,
				addition: 'files',
			});

			expect(error.message).toBe(
				'Not enough storage. These files need 200 MB, but this agent has 100 MB left of its 1.5 GB. Remove files or collections to make room.',
			);
			expect(error.meta).toEqual({
				limit: 'storage',
				scope: 'agent',
				limitBytes,
				requiredBytes: 200 * MB,
				availableBytes: 100 * MB,
			});
		});

		it('states what the collection needs when the agent adds a collection', () => {
			const error = agentStorageLimitError({
				limitBytes,
				usedBytes: limitBytes - 100 * MB,
				requiredBytes: 200 * MB,
				addition: 'collection',
			});

			expect(error.message).toBe(
				'Not enough storage. This collection needs 200 MB, but this agent has 100 MB left of its 1.5 GB. Remove files or collections to make room.',
			);
		});

		it('has no space left, not a negative space, for an agent over its limit', () => {
			const error = agentStorageLimitError({
				limitBytes,
				usedBytes: limitBytes + MB,
				requiredBytes: 1,
				addition: 'files',
			});

			expect(error.meta).toMatchObject({ availableBytes: 0 });
		});

		it('states sizes below 1 MB in KB, not as 0 MB', () => {
			const error = agentStorageLimitError({
				limitBytes,
				usedBytes: limitBytes - 300 * 1024,
				requiredBytes: 500 * 1024,
				addition: 'files',
			});

			expect(error.message).toBe(
				'Not enough storage. These files need 500 KB, but this agent has 300 KB left of its 1.5 GB. Remove files or collections to make room.',
			);
		});

		it('never shows the needed size as equal to the space left', () => {
			const error = agentStorageLimitError({
				limitBytes,
				usedBytes: limitBytes - 1024,
				requiredBytes: 1025,
				addition: 'files',
			});

			expect(error.message).toContain('These files need 2 KB, but this agent has 1 KB left');
		});
	});

	describe('agentOverStorageLimitError', () => {
		it('asks to remove files or collections to publish, and carries the used size', () => {
			const error = agentOverStorageLimitError({ limitBytes, usedBytes: limitBytes + MB });

			expect(error).toBeInstanceOf(KnowledgeStorageLimitError);
			expect(error.httpStatusCode).toBe(400);
			expect(error.message).toBe(
				'This agent is over its 1.5 GB storage limit. Remove files or collections to publish.',
			);
			expect(error.meta).toEqual({
				limit: 'storage',
				scope: 'agentOverLimit',
				limitBytes,
				usedBytes: limitBytes + MB,
			});
			expect(error.reason).toBe('total_limit');
		});
	});

	describe('agentsStorageLimitError', () => {
		const agent = (n: number) => ({
			id: `agent-${n}`,
			name: `Agent ${n}`,
			projectId: 'project-1',
			usedBytes: limitBytes,
		});

		it('names an agent', () => {
			const error = agentsStorageLimitError(limitBytes, [agent(1)]);

			expect(error.message).toBe(
				'This upload puts 1 agent over its 1.5 GB storage limit. Agents: Agent 1.',
			);
		});

		it('names up to five agents', () => {
			const agents = [1, 2, 3, 4, 5].map(agent);

			expect(agentsStorageLimitError(limitBytes, agents).message).toBe(
				'This upload puts 5 agents over their 1.5 GB storage limit. Agents: Agent 1, Agent 2, Agent 3, Agent 4, Agent 5.',
			);
		});

		it('gives only the count above five agents, and all agents in meta', () => {
			const agents = [1, 2, 3, 4, 5, 6].map(agent);
			const error = agentsStorageLimitError(limitBytes, agents);

			expect(error.message).toBe('This upload puts 6 agents over their 1.5 GB storage limit.');
			expect(error.meta).toEqual({ limit: 'storage', scope: 'agents', limitBytes, agents });
		});
	});

	describe('knowledgeOffOverLimitMessage', () => {
		it('names the limit', () => {
			expect(knowledgeOffOverLimitMessage(limitBytes)).toBe(
				'Knowledge is off: this agent is over its 1.5 GB storage limit. Remove files or collections to use it.',
			);
		});
	});
});
