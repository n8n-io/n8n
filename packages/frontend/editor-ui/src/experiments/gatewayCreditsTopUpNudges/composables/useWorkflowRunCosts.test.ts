import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import { useWorkflowRunCosts } from './useWorkflowRunCosts';

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(),
}));

function usage(executionId: string, cost: number): AiGatewayUsageEntry {
	return { provider: 'openai', model: 'gpt-5-mini', timestamp: 0, cost, metadata: { executionId } };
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
		it('reads one page when the page ends outside the run', async () => {
			vi.mocked(getGatewayUsage).mockResolvedValueOnce(
				page([usage('exec-1', 1), usage('exec-2', 2), usage('other', 9)], 500),
			);

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1', 'exec-2']);

			expect(cost).toBe(3);
			expect(getGatewayUsage).toHaveBeenCalledTimes(1);
		});

		it('reads the next page when the page ends inside the run', async () => {
			vi.mocked(getGatewayUsage)
				.mockResolvedValueOnce(page([usage('exec-1', 1), usage('exec-2', 2)], 500))
				.mockResolvedValueOnce(page([usage('exec-2', 4), usage('other', 9)], 500));

			const cost = await useWorkflowRunCosts().fetchEvaluationRunCost(['exec-1', 'exec-2']);

			expect(cost).toBe(7);
			expect(getGatewayUsage).toHaveBeenNthCalledWith(2, expect.anything(), 2, 250);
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
