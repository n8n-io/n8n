import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';

const api = vi.hoisted(() => ({
	estimateComparison: vi.fn(),
	startComparison: vi.fn(),
	replayComparison: vi.fn(),
	listComparisons: vi.fn(),
	getComparison: vi.fn(),
	cancelComparison: vi.fn(),
	deleteComparison: vi.fn(),
	getQualityCheckSchedule: vi.fn(),
	saveQualityCheckSchedule: vi.fn(),
}));

vi.mock('@/features/agents/agentComparisons.api', () => api);
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));

const input = { models: [{ model: 'openai/gpt-4o', credential: 'cred-1' }], repeats: 2 };
const ctx = { baseUrl: '/rest' };

describe('useAgentComparisonsStore', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

	it('lists the comparisons of an agent', async () => {
		api.listComparisons.mockResolvedValue([{ id: 'cmp-1' }, { id: 'cmp-2' }]);
		const store = useAgentComparisonsStore();

		await store.list('project-1', 'agent-1');

		expect(api.listComparisons).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1');
		expect(store.summaries.map((item) => item.id)).toEqual(['cmp-1', 'cmp-2']);
	});

	it('shows no comparisons of another agent, also when the list of this agent fails to load', async () => {
		api.listComparisons.mockResolvedValueOnce([{ id: 'cmp-1' }]);
		const store = useAgentComparisonsStore();
		await store.list('project-1', 'agent-1');

		api.listComparisons.mockRejectedValueOnce(new Error('offline'));
		await expect(store.list('project-1', 'agent-2')).rejects.toThrow('offline');

		expect(store.summariesFor('agent-2')).toEqual([]);
		expect(store.summariesFor('agent-1')).toEqual([]);
	});

	it('keeps the list of the agent that was asked for last', async () => {
		let resolveFirst: (value: unknown) => void = () => {};
		api.listComparisons
			.mockImplementationOnce(async () => await new Promise((resolve) => (resolveFirst = resolve)))
			.mockResolvedValueOnce([{ id: 'cmp-2' }]);
		const store = useAgentComparisonsStore();

		const first = store.list('project-1', 'agent-1');
		await store.list('project-1', 'agent-2');
		resolveFirst([{ id: 'cmp-1' }]);
		await first;

		expect(store.summariesFor('agent-2').map((item) => item.id)).toEqual(['cmp-2']);
		expect(store.summariesFor('agent-1')).toEqual([]);
	});

	it('gives a report only to the agent it belongs to', async () => {
		api.getComparison.mockResolvedValue({ id: 'cmp-1', agentId: 'agent-1', status: 'completed' });
		const store = useAgentComparisonsStore();

		await store.load('project-1', 'agent-1', 'cmp-1');

		expect(store.reportFor('agent-1', 'cmp-1')?.id).toBe('cmp-1');
		expect(store.reportFor('agent-2', 'cmp-1')).toBeUndefined();
	});

	it('loads a report and keeps it by id', async () => {
		api.getComparison.mockResolvedValue({ id: 'cmp-1', status: 'running' });
		const store = useAgentComparisonsStore();

		const report = await store.load('project-1', 'agent-1', 'cmp-1');

		expect(api.getComparison).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1', 'cmp-1');
		expect(report).toEqual({ id: 'cmp-1', status: 'running' });
		expect(store.reports['cmp-1']).toEqual(report);
	});

	it('keeps the newest report when an older response for the same comparison comes last', async () => {
		let answerOld: (value: unknown) => void = () => {};
		api.getComparison
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answerOld = resolve;
				}),
			)
			.mockResolvedValueOnce({ id: 'cmp-1', status: 'completed' });
		const store = useAgentComparisonsStore();

		const old = store.load('project-1', 'agent-1', 'cmp-1');
		await store.load('project-1', 'agent-1', 'cmp-1');
		answerOld({ id: 'cmp-1', status: 'running' });
		await old;

		expect(store.reports['cmp-1']).toEqual({ id: 'cmp-1', status: 'completed' });
	});

	it('does not replace a completed report with a running one', async () => {
		api.getComparison
			.mockResolvedValueOnce({ id: 'cmp-1', status: 'completed' })
			.mockResolvedValueOnce({ id: 'cmp-1', status: 'running' });
		const store = useAgentComparisonsStore();

		await store.load('project-1', 'agent-1', 'cmp-1');
		const second = await store.load('project-1', 'agent-1', 'cmp-1');

		expect(second).toEqual({ id: 'cmp-1', status: 'completed' });
		expect(store.reports['cmp-1']).toEqual({ id: 'cmp-1', status: 'completed' });
	});

	it('estimates and starts a comparison with the input of the user', async () => {
		api.estimateComparison.mockResolvedValue({ cases: 2, runs: 12 });
		api.startComparison.mockResolvedValue({ id: 'cmp-1' });
		const store = useAgentComparisonsStore();

		expect(await store.estimate('project-1', 'agent-1', input)).toEqual({ cases: 2, runs: 12 });
		expect(await store.start('project-1', 'agent-1', input)).toEqual({ id: 'cmp-1' });
		expect(api.estimateComparison).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1', input);
		expect(api.startComparison).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1', input);
	});

	it('replays the tried models of a comparison on the examples that were asked for', async () => {
		api.replayComparison.mockResolvedValue({ id: 'cmp-1' });
		const store = useAgentComparisonsStore();

		expect(await store.replay('project-1', 'agent-1', 'cmp-1', ['g1'])).toEqual({ id: 'cmp-1' });
		expect(api.replayComparison).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1', 'cmp-1', ['g1']);
	});

	it('answers whether a cancel stopped a job', async () => {
		api.cancelComparison.mockResolvedValue({ cancelled: true });
		const store = useAgentComparisonsStore();

		expect(await store.cancel('project-1', 'agent-1', 'cmp-1')).toBe(true);
		expect(api.cancelComparison).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1', 'cmp-1');
	});

	it('removes a comparison from the list and the reports after the server removed it', async () => {
		api.listComparisons.mockResolvedValue([{ id: 'cmp-1' }, { id: 'cmp-2' }]);
		api.getComparison.mockResolvedValue({ id: 'cmp-1' });
		api.deleteComparison.mockResolvedValue({ success: true });
		const store = useAgentComparisonsStore();
		await store.list('project-1', 'agent-1');
		await store.load('project-1', 'agent-1', 'cmp-1');

		await store.remove('project-1', 'agent-1', 'cmp-1');

		expect(api.deleteComparison).toHaveBeenCalledWith(ctx, 'project-1', 'agent-1', 'cmp-1');
		expect(store.summaries.map((item) => item.id)).toEqual(['cmp-2']);
		expect(store.reports['cmp-1']).toBeUndefined();
	});

	it('keeps a comparison in the list when the server refuses to remove it', async () => {
		api.listComparisons.mockResolvedValue([{ id: 'cmp-1' }]);
		api.deleteComparison.mockRejectedValue(new Error('forbidden'));
		const store = useAgentComparisonsStore();
		await store.list('project-1', 'agent-1');

		await expect(store.remove('project-1', 'agent-1', 'cmp-1')).rejects.toThrow('forbidden');

		expect(store.summaries).toHaveLength(1);
	});

	describe('schedule', () => {
		const weekly = { agentId: 'agent-a', cadence: 'weekly', spendCapUsd: 80 };

		it('clears the schedule of the agent before while the next one loads', async () => {
			const store = useAgentComparisonsStore();
			api.getQualityCheckSchedule.mockResolvedValueOnce(weekly);
			await store.loadSchedule('project-1', 'agent-a');
			api.getQualityCheckSchedule.mockRejectedValueOnce(new Error('offline'));

			await expect(store.loadSchedule('project-1', 'agent-b')).rejects.toThrow('offline');

			// A save now cannot send the weekly schedule of agent A to agent B.
			expect(store.schedule).toBeNull();
		});

		it('drops a late answer for the agent before', async () => {
			const store = useAgentComparisonsStore();
			let answerA: (value: unknown) => void = () => {};
			api.getQualityCheckSchedule
				.mockReturnValueOnce(new Promise((resolve) => (answerA = resolve)))
				.mockResolvedValueOnce(null);

			const loadA = store.loadSchedule('project-1', 'agent-a');
			await store.loadSchedule('project-1', 'agent-b');
			answerA(weekly);
			await loadA;

			expect(store.schedule).toBeNull();
		});

		it('drops the answer of a save when another agent opened meanwhile', async () => {
			const store = useAgentComparisonsStore();
			let answerSave: (value: unknown) => void = () => {};
			api.saveQualityCheckSchedule.mockReturnValueOnce(
				new Promise((resolve) => (answerSave = resolve)),
			);
			api.getQualityCheckSchedule.mockResolvedValueOnce(null);

			const save = store.saveSchedule('project-1', 'agent-a', {
				cadence: 'weekly',
				spendCapUsd: 80,
			});
			await store.loadSchedule('project-1', 'agent-b');
			answerSave(weekly);
			await save;

			expect(store.schedule).toBeNull();
		});
	});
});
