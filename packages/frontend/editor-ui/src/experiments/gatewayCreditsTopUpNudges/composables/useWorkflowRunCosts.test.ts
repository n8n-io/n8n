import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import { useWorkflowRunCosts } from './useWorkflowRunCosts';

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(),
}));

function usage(executionId: string, cost: number, timestamp = 0): AiGatewayUsageEntry {
	return { provider: 'openai', model: 'gpt-5-mini', timestamp, cost, metadata: { executionId } };
}

function page(entries: AiGatewayUsageEntry[], total: number) {
	return { entries, total };
}

describe('useWorkflowRunCosts', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia());
	});

	describe('fetchEvaluationRunCost', () => {
		it('stops at the first page that holds none of the run', async () => {
			vi.mocked(getGatewayUsage)
				.mockResolvedValueOnce(page([usage('exec-1', 1, 40), usage('exec-2', 2, 30)], 500))
				.mockResolvedValueOnce(page([usage('other', 9, 20)], 500));

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1', 'exec-2']);

			expect(cost).toBe(3);
			expect(getGatewayUsage).toHaveBeenCalledTimes(2);
		});

		it('reads on when other usage ends a page in the middle of the run', async () => {
			vi.mocked(getGatewayUsage)
				.mockResolvedValueOnce(page([usage('exec-1', 1, 40), usage('other', 9, 35)], 500))
				.mockResolvedValueOnce(page([usage('exec-2', 4, 30)], 500))
				.mockResolvedValueOnce(page([usage('other', 9, 20)], 500));

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1', 'exec-2']);

			expect(cost).toBe(5);
			expect(getGatewayUsage).toHaveBeenNthCalledWith(2, expect.anything(), 2, 250);
		});

		it('counts an entry once when new usage moves it to the next page', async () => {
			vi.mocked(getGatewayUsage)
				.mockResolvedValueOnce(page([usage('exec-1', 1, 40), usage('exec-2', 2, 30)], 500))
				// New usage came in, so the last entry of the first page is read again.
				.mockResolvedValueOnce(page([usage('exec-2', 2, 30), usage('exec-2', 4, 20)], 501))
				.mockResolvedValueOnce(page([usage('other', 9, 10)], 501));

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1', 'exec-2']);

			expect(cost).toBe(7);
		});

		it('reads one page when it holds all the usage', async () => {
			vi.mocked(getGatewayUsage).mockResolvedValueOnce(
				page([usage('exec-1', 1, 40), usage('exec-2', 2, 30)], 2),
			);

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1', 'exec-2']);

			expect(cost).toBe(3);
			expect(getGatewayUsage).toHaveBeenCalledTimes(1);
		});

		it('returns no cost when the run is larger than the pages it reads', async () => {
			vi.mocked(getGatewayUsage).mockResolvedValue(page([usage('exec-1', 1)], 5000));

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1']);

			expect(cost).toBeUndefined();
			expect(getGatewayUsage).toHaveBeenCalledTimes(4);
		});

		it('returns no cost when the request fails', async () => {
			vi.mocked(getGatewayUsage).mockRejectedValue(new Error('Gateway down'));

			expect(await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1'])).toBeUndefined();
		});
	});
});
