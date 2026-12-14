import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

import { getExecutionSelfHealingStatuses, getWorkflowSelfHealingStatuses } from './selfHealing.api';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

const makeRestApiRequestMock = vi.mocked(makeRestApiRequest);

describe('selfHealing.api', () => {
	const context: IRestApiContext = {
		baseUrl: 'http://localhost:5678/rest',
		pushRef: 'push-ref-1',
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('posts workflow IDs to the workflow self-healing status endpoint', async () => {
		const expected = {
			'wf-1': {
				covered: true,
				configurationId: 3,
				openFixCount: 1,
				latestOpenFix: { resultId: 'res-1', projectId: 'proj-1', workflowId: 'wf-1' },
			},
		};
		makeRestApiRequestMock.mockResolvedValueOnce(expected);

		const result = await getWorkflowSelfHealingStatuses(context, ['wf-1', 'wf-2']);

		expect(makeRestApiRequestMock).toHaveBeenCalledWith(
			context,
			'POST',
			'/self-healing/workflows/status',
			{ workflowIds: ['wf-1', 'wf-2'] },
		);
		expect(result).toEqual(expected);
	});

	it('posts execution IDs to the execution self-healing status endpoint', async () => {
		const expected = {
			'exec-1': {
				resultId: 'res-1',
				projectId: 'proj-1',
				workflowId: 'wf-1',
				outcome: 'fix_ready',
			},
		};
		makeRestApiRequestMock.mockResolvedValueOnce(expected);

		const result = await getExecutionSelfHealingStatuses(context, ['exec-1']);

		expect(makeRestApiRequestMock).toHaveBeenCalledWith(
			context,
			'POST',
			'/self-healing/executions/status',
			{ executionIds: ['exec-1'] },
		);
		expect(result).toEqual(expected);
	});
});
