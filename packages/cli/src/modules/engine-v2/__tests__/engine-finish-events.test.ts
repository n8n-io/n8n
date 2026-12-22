import type { EngineStores, ExecutionStore } from '@n8n/engine';
import { mock } from 'vitest-mock-extended';

import { emitFinishEvents } from '../engine-finish-events';

describe('emitFinishEvents', () => {
	const ended = {
		finishedAt: new Date('2026-12-18T10:00:00.000Z'),
		workflowId: 'wf-1',
		mode: 'production' as const,
	};
	const onFinished = vi.fn();
	const store = mock<ExecutionStore>();
	const executionStore = () =>
		emitFinishEvents({ executionStore: store } as unknown as EngineStores, onFinished)
			.executionStore;

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it.each([
		{
			status: 'completed',
			end: async () => await executionStore().finishExecution('e1', 'completed'),
		},
		{ status: 'failed', end: async () => await executionStore().finishExecution('e1', 'failed') },
		{ status: 'cancelled', end: async () => await executionStore().cancelExecution('e1') },
	] as const)('emits one event for a $status execution', async ({ status, end }) => {
		store.finishExecution.mockResolvedValue(ended);
		store.cancelExecution.mockResolvedValue(ended);

		await expect(end()).resolves.toBe(ended);

		expect(onFinished).toHaveBeenCalledExactlyOnceWith({
			workflowId: 'wf-1',
			mode: 'production',
			status,
		});
	});

	it('emits nothing when another write already ended the execution', async () => {
		store.finishExecution.mockResolvedValue(null);
		store.cancelExecution.mockResolvedValue(null);

		await executionStore().finishExecution('e1', 'failed');
		await executionStore().cancelExecution('e1');

		expect(onFinished).not.toHaveBeenCalled();
	});

	it('emits nothing for a store that returns only the finish time', async () => {
		const finishedOnly = { finishedAt: ended.finishedAt };
		store.finishExecution.mockResolvedValue(finishedOnly);

		await expect(executionStore().finishExecution('e1', 'completed')).resolves.toBe(finishedOnly);

		expect(onFinished).not.toHaveBeenCalled();
	});

	it('returns the result when a listener throws', async () => {
		store.finishExecution.mockResolvedValue(ended);
		onFinished.mockImplementation(() => {
			throw new Error('listener failed');
		});

		await expect(executionStore().finishExecution('e1', 'completed')).resolves.toBe(ended);
	});

	it('passes every other call to the store', async () => {
		store.loadExecutionStatus.mockResolvedValue('running');

		await expect(executionStore().loadExecutionStatus('e1')).resolves.toBe('running');
	});
});
