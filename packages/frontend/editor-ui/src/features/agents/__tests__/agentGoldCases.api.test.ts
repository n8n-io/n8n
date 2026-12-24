import { makeRestApiRequest } from '@n8n/rest-api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	listGoldCases,
	refreshGoldCaseMessages,
	setGoldCaseState,
	updateGoal,
} from '@/features/agents/agentGoldCases.api';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

const restApiContext = { baseUrl: '/rest', pushRef: 'push-ref' };

describe('agentGoldCases.api', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('lists the gold cases of an agent', async () => {
		const response = [{ id: 'g1', threadId: 't1', state: 'gold', firstUserMessage: 'Hi' }];
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(response);

		const result = await listGoldCases(restApiContext, 'project-1', 'agent-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			'GET',
			'/projects/project-1/agents/v2/agent-1/gold-cases',
		);
		expect(result).toBe(response);
	});

	it.each(['gold', 'rejected', 'empty'] as const)(
		'sends the state %s of a session with a PUT',
		async (state) => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ state });

			const result = await setGoldCaseState(
				restApiContext,
				'project-1',
				'agent-1',
				'thread-1',
				state,
			);

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'PUT',
				'/projects/project-1/agents/v2/agent-1/threads/thread-1/gold-case',
				{ state },
			);
			expect(result).toEqual({ state });
		},
	);

	it('lets a failed request reach the caller', async () => {
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(new Error('forbidden'));

		await expect(listGoldCases(restApiContext, 'project-1', 'agent-1')).rejects.toThrow(
			'forbidden',
		);
	});

	it('asks the server to refresh the messages of a gold case with a POST', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ refreshed: true });

		const result = await refreshGoldCaseMessages(restApiContext, 'project-1', 'agent-1', 't1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			'POST',
			'/projects/project-1/agents/v2/agent-1/threads/t1/gold-case/refresh',
		);
		expect(result).toEqual({ refreshed: true });
	});

	it('sends the goal of a session with a PATCH', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ goal: 'Find the order' });

		const result = await updateGoal(
			restApiContext,
			'project-1',
			'agent-1',
			'thread-1',
			'Find the order',
		);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			'PATCH',
			'/projects/project-1/agents/v2/agent-1/threads/thread-1/gold-case/goal',
			{ goal: 'Find the order' },
		);
		expect(result).toEqual({ goal: 'Find the order' });
	});
});
