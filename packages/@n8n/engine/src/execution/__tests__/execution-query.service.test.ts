import { describe, expect, it, vi } from 'vitest';

import { ExecutionQueryService } from '../execution-query.service';
import { ExecutionNotFoundError } from '../execution-store';
import type {
	ExecutionViewStore,
	ExecutionListItemView,
	ExecutionView,
	ExecutionStatusView,
	ExecutionWithStepsView,
	StepResultsView,
	StepStatusView,
	StepView,
} from '../execution-view-store';

function makeViewStore(overrides: Partial<ExecutionViewStore> = {}): ExecutionViewStore {
	return {
		listExecutionViews: vi.fn().mockResolvedValue([]),
		countExecutionViews: vi.fn().mockResolvedValue(0),
		countLiveExecutions: vi.fn(),
		loadExecutionView: vi.fn(),
		loadExecutionWithStepsView: vi.fn(),
		loadLatestExecutionWithStepsView: vi.fn(),
		loadExecutionStatusView: vi.fn(),
		loadStepResultsView: vi.fn(),
		...overrides,
	};
}

describe('ExecutionQueryService', () => {
	it('uses lookahead to report the next page cursor without including it in the page', async () => {
		const rows = [
			{ id: '1', createdAt: '2026-01-01T00:00:00.000Z' },
			{ id: '2', createdAt: '2026-01-02T00:00:00.000Z' },
			{ id: '3', createdAt: '2026-01-03T00:00:00.000Z' },
		] as unknown as ExecutionListItemView[];
		const store = makeViewStore({
			listExecutionViews: vi.fn().mockResolvedValue(rows),
			countExecutionViews: vi.fn().mockResolvedValue(8),
		});
		const service = new ExecutionQueryService(store);
		await expect(
			service.searchExecutions({ workflowIds: ['wf'], limit: 2, includeTotal: true }),
		).resolves.toEqual({
			items: rows.slice(0, 2),
			nextCursor: { id: '2', createdAt: '2026-01-02T00:00:00.000Z' },
			total: 8,
		});
		expect(store.listExecutionViews).toHaveBeenCalledWith(expect.objectContaining({ limit: 3 }));
	});

	it('does not count when the request does not ask for a total', async () => {
		const store = makeViewStore();
		await expect(
			new ExecutionQueryService(store).searchExecutions({ workflowIds: 'all', limit: 20 }),
		).resolves.toEqual({ items: [], nextCursor: null });
		expect(store.countExecutionViews).not.toHaveBeenCalled();
	});
	it('getExecution loads and returns the execution view', async () => {
		const execution = { id: 'exec-1' } as ExecutionView;
		const viewStore = makeViewStore({
			loadExecutionView: vi.fn().mockResolvedValue(execution),
		});
		const service = new ExecutionQueryService(viewStore);

		await expect(service.getExecution('exec-1')).resolves.toBe(execution);
		expect(viewStore.loadExecutionView).toHaveBeenCalledWith('exec-1');
	});

	it('getExecution propagates ExecutionNotFoundError', async () => {
		const viewStore = makeViewStore({
			loadExecutionView: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-1')),
		});
		const service = new ExecutionQueryService(viewStore);

		await expect(service.getExecution('exec-1')).rejects.toBeInstanceOf(ExecutionNotFoundError);
	});

	it('getExecutionWithSteps loads the execution and its steps in one call', async () => {
		const execution = {
			id: 'exec-1',
			steps: [{ id: 'step-1' }] as StepView[],
		} as ExecutionWithStepsView;
		const viewStore = makeViewStore({
			loadExecutionWithStepsView: vi.fn().mockResolvedValue(execution),
		});
		const service = new ExecutionQueryService(viewStore);

		await expect(service.getExecutionWithSteps('exec-1')).resolves.toBe(execution);
		expect(viewStore.loadExecutionWithStepsView).toHaveBeenCalledWith('exec-1');
		expect(viewStore.loadExecutionView).not.toHaveBeenCalled();
	});

	it('findLatestExecutionWithSteps reads the newest match and its steps in one call', async () => {
		const execution = {
			id: 'exec-1',
			steps: [{ id: 'step-1' }] as StepView[],
		} as ExecutionWithStepsView;
		const viewStore = makeViewStore({
			loadLatestExecutionWithStepsView: vi.fn().mockResolvedValue(execution),
		});
		const service = new ExecutionQueryService(viewStore);
		const filter = { workflowIds: ['wf'], status: ['completed' as const] };

		await expect(service.findLatestExecutionWithSteps(filter)).resolves.toBe(execution);
		expect(viewStore.loadLatestExecutionWithStepsView).toHaveBeenCalledWith(filter);
		expect(viewStore.listExecutionViews).not.toHaveBeenCalled();
	});

	it('findLatestExecutionWithSteps reports undefined when nothing matches', async () => {
		const viewStore = makeViewStore({
			loadLatestExecutionWithStepsView: vi.fn().mockResolvedValue(undefined),
		});
		const service = new ExecutionQueryService(viewStore);

		await expect(
			service.findLatestExecutionWithSteps({ workflowIds: ['wf'] }),
		).resolves.toBeUndefined();
	});

	it('getExecutionWithSteps propagates ExecutionNotFoundError', async () => {
		const viewStore = makeViewStore({
			loadExecutionWithStepsView: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-1')),
		});
		const service = new ExecutionQueryService(viewStore);

		await expect(service.getExecutionWithSteps('exec-1')).rejects.toBeInstanceOf(
			ExecutionNotFoundError,
		);
	});

	describe('getExecutionStatus', () => {
		const step = (
			id: string,
			nodeId: string,
			iteration: number,
			status: StepStatusView['status'],
		): StepStatusView => ({
			id,
			nodeId,
			iteration,
			status,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:01.000Z',
		});

		const statusView = (steps: StepStatusView[]) =>
			({
				id: 'exec-1',
				status: 'running',
				steps,
				subExecutions: [],
			}) as unknown as ExecutionStatusView;

		it('reads no results when the request names no node', async () => {
			const status = statusView([step('s1', 'a', 0, 'completed')]);
			const viewStore = makeViewStore({
				loadExecutionStatusView: vi.fn().mockResolvedValue(status),
			});

			await expect(new ExecutionQueryService(viewStore).getExecutionStatus('exec-1')).resolves.toBe(
				status,
			);
			expect(viewStore.loadStepResultsView).not.toHaveBeenCalled();
		});

		it('reads no results while the last pass of a named node has none', async () => {
			const status = statusView([
				step('s1', 'loop-body', 0, 'completed'),
				step('s2', 'loop-body', 1, 'running'),
				step('s3', 'wait', 0, 'waiting'),
				step('s4', 'other', 0, 'completed'),
			]);
			const viewStore = makeViewStore({
				loadExecutionStatusView: vi.fn().mockResolvedValue(status),
			});

			await expect(
				new ExecutionQueryService(viewStore).getExecutionStatus('exec-1', [
					'loop-body',
					'wait',
					'not-started',
				]),
			).resolves.toBe(status);
			expect(viewStore.loadStepResultsView).not.toHaveBeenCalled();
		});

		it('reads the result of the last pass of each named node that has one', async () => {
			const status = statusView([
				step('s1', 'loop-body', 1, 'completed'),
				step('s2', 'loop-body', 0, 'completed'),
				step('s3', 'failing', 0, 'failed'),
				step('s4', 'running', 0, 'running'),
				step('s5', 'not-named', 0, 'completed'),
			]);
			const results: StepResultsView = {
				workflow: { id: 'wf-1' },
				steps: [
					{ id: 's1', outputs: [[{ json: { n: 1 } }]], outputSources: null, error: null },
					{ id: 's3', outputs: null, outputSources: null, error: { name: 'E', message: 'no' } },
				],
			};
			const viewStore = makeViewStore({
				loadExecutionStatusView: vi.fn().mockResolvedValue(status),
				loadStepResultsView: vi.fn().mockResolvedValue(results),
			});

			await expect(
				new ExecutionQueryService(viewStore).getExecutionStatus('exec-1', [
					'loop-body',
					'failing',
					'running',
				]),
			).resolves.toEqual({ ...status, results });
			expect(viewStore.loadStepResultsView).toHaveBeenCalledWith('exec-1', ['s1', 's3']);
		});
	});
});
