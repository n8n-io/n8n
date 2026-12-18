import type { EventService } from '@n8n/backend-services';
import type { EngineStores, ExecutionStore } from '@n8n/engine';
import { mock } from 'vitest-mock-extended';

import { emitFinishEvents } from '../engine-finish-events';

describe('emitFinishEvents', () => {
	const finishedAt = new Date('2026-12-18T10:00:00.000Z');
	const eventService = mock<EventService>();
	const store = mock<ExecutionStore>();
	const stores = (): EngineStores =>
		({
			executionStore: store,
			stepStore: {},
			executionViewStore: {},
		}) as unknown as EngineStores;

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it.each(['completed', 'failed'] as const)(
		'emits a %s finish that won the compare-and-set',
		async (status) => {
			const ended = { finishedAt, workflowId: 'wf-1', mode: 'production' as const };
			store.finishExecution.mockResolvedValue(ended);

			const result = await emitFinishEvents(stores(), eventService).executionStore.finishExecution(
				'e1',
				status,
			);

			expect(result).toBe(ended);
			expect(store.finishExecution).toHaveBeenCalledWith('e1', status);
			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('engine-v2-execution-finished', {
				workflowId: 'wf-1',
				mode: 'production',
				status,
			});
		},
	);

	it('emits a cancel that won the compare-and-set', async () => {
		store.cancelExecution.mockResolvedValue({ finishedAt, workflowId: 'wf-2', mode: 'manual' });

		await emitFinishEvents(stores(), eventService).executionStore.cancelExecution('e2');

		expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('engine-v2-execution-finished', {
			workflowId: 'wf-2',
			mode: 'manual',
			status: 'cancelled',
		});
	});

	it('emits nothing when another write already ended the execution', async () => {
		store.finishExecution.mockResolvedValue(null);
		store.cancelExecution.mockResolvedValue(null);
		const { executionStore } = emitFinishEvents(stores(), eventService);

		expect(await executionStore.finishExecution('e1', 'failed')).toBeNull();
		expect(await executionStore.cancelExecution('e1')).toBeNull();

		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('returns the finish when a listener throws', async () => {
		const ended = { finishedAt, workflowId: 'wf-1', mode: 'production' as const };
		store.finishExecution.mockResolvedValue(ended);
		eventService.emit.mockImplementation(() => {
			throw new Error('listener failed');
		});

		await expect(
			emitFinishEvents(stores(), eventService).executionStore.finishExecution('e1', 'completed'),
		).resolves.toBe(ended);
	});

	it('passes every other call to the store', async () => {
		store.loadExecutionStatus.mockResolvedValue('running');

		const { executionStore } = emitFinishEvents(stores(), eventService);

		await expect(executionStore.loadExecutionStatus('e1')).resolves.toBe('running');
		expect(store.loadExecutionStatus).toHaveBeenCalledWith('e1');
	});
});
