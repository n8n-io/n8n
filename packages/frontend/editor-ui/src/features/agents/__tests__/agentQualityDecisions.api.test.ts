import { makeRestApiRequest } from '@n8n/rest-api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	dismissModel,
	getQualityDecisions,
	undoModelDismissal,
} from '@/features/agents/agentQualityDecisions.api';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

const restApiContext = { baseUrl: '/rest', pushRef: 'push-ref' };
const base = '/projects/project-1/agents/v2/agent-1/quality-decisions';

describe('agentQualityDecisions.api', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('gets the decisions of an agent', async () => {
		const response = { published: [], dismissals: [] };
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(response);

		const result = await getQualityDecisions(restApiContext, 'project-1', 'agent-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(restApiContext, 'GET', base);
		expect(result).toBe(response);
	});

	it('dismisses a model with a PUT', async () => {
		await dismissModel(restApiContext, 'project-1', 'agent-1', {
			comparisonId: 'cmp-1',
			modelKey: 'openrouter/amazon/nova@c2',
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(restApiContext, 'PUT', `${base}/dismissals`, {
			comparisonId: 'cmp-1',
			modelKey: 'openrouter/amazon/nova@c2',
		});
	});

	it('sends the keys of an undo as query params of a DELETE', async () => {
		await undoModelDismissal(restApiContext, 'project-1', 'agent-1', {
			baselineKey: 'openai/gpt@c1',
			modelKey: 'openrouter/amazon/nova@c2',
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			'DELETE',
			`${base}/dismissals`,
			{ baselineKey: 'openai/gpt@c1', modelKey: 'openrouter/amazon/nova@c2' },
		);
	});
});
