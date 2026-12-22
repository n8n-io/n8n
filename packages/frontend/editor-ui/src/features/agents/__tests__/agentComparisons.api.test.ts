import { makeRestApiRequest } from '@n8n/rest-api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	cancelComparison,
	deleteComparison,
	estimateComparison,
	getComparison,
	listComparisons,
	replayComparison,
	startComparison,
} from '@/features/agents/agentComparisons.api';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

const restApiContext = { baseUrl: '/rest', pushRef: 'push-ref' };
const base = '/projects/project-1/agents/v2/agent-1/model-comparisons';
const input = {
	models: [{ model: 'openai/gpt-4o', credential: 'cred-1' }],
	repeats: 3,
	goldCaseIds: ['g1'],
};

describe('agentComparisons.api', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(makeRestApiRequest).mockResolvedValue({});
	});

	it.each([
		[
			'estimateComparison',
			async () => await estimateComparison(restApiContext, 'project-1', 'agent-1', input),
			'POST',
			`${base}/estimate`,
			input,
		],
		[
			'startComparison',
			async () => await startComparison(restApiContext, 'project-1', 'agent-1', input),
			'POST',
			base,
			input,
		],
		[
			'replayComparison',
			async () => await replayComparison(restApiContext, 'project-1', 'agent-1', 'cmp-1', ['g1']),
			'POST',
			`${base}/cmp-1/replay`,
			{ goldCaseIds: ['g1'] },
		],
		[
			'listComparisons',
			async () => await listComparisons(restApiContext, 'project-1', 'agent-1'),
			'GET',
			base,
			undefined,
		],
		[
			'getComparison',
			async () => await getComparison(restApiContext, 'project-1', 'agent-1', 'cmp-1'),
			'GET',
			`${base}/cmp-1`,
			undefined,
		],
		[
			'cancelComparison',
			async () => await cancelComparison(restApiContext, 'project-1', 'agent-1', 'cmp-1'),
			'POST',
			`${base}/cmp-1/cancel`,
			undefined,
		],
		[
			'deleteComparison',
			async () => await deleteComparison(restApiContext, 'project-1', 'agent-1', 'cmp-1'),
			'DELETE',
			`${base}/cmp-1`,
			undefined,
		],
	] as const)(
		'%s sends one request to the right route',
		async (_name, call, method, path, body) => {
			await call();

			expect(makeRestApiRequest).toHaveBeenCalledTimes(1);
			const args = vi.mocked(makeRestApiRequest).mock.calls[0];
			expect(args.slice(0, 3)).toEqual([restApiContext, method, path]);
			expect(args[3]).toEqual(body);
		},
	);

	it('returns the response of the server', async () => {
		const report = { id: 'cmp-1' };
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(report);

		expect(await getComparison(restApiContext, 'project-1', 'agent-1', 'cmp-1')).toBe(report);
	});

	it('lets a failed request reach the caller', async () => {
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(new Error('boom'));

		await expect(startComparison(restApiContext, 'project-1', 'agent-1', input)).rejects.toThrow(
			'boom',
		);
	});
});
