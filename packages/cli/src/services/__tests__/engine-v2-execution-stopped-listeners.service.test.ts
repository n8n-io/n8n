import type { Logger } from '@n8n/backend-common';
import type { ExecutionStoppedEvent } from '@n8n/engine';
import { mock } from 'vitest-mock-extended';

import { EngineV2ExecutionStoppedListeners } from '@/services/engine-v2-execution-stopped-listeners.service';

const completed: ExecutionStoppedEvent = {
	type: 'execution:completed',
	executionId: 'exec-1',
	workflowId: 'wf-1',
	at: '2026-01-01T00:00:00.000Z',
};

describe('EngineV2ExecutionStoppedListeners', () => {
	let scopedLogger: Logger;
	let listeners: EngineV2ExecutionStoppedListeners;

	beforeEach(() => {
		scopedLogger = mock<Logger>();
		listeners = new EngineV2ExecutionStoppedListeners(mock<Logger>({ scoped: () => scopedLogger }));
	});

	it('passes the event to each listener', async () => {
		const first = vi.fn();
		const second = vi.fn();
		listeners.add(first);
		listeners.add(second);

		await listeners.notify(completed);

		expect(first).toHaveBeenCalledExactlyOnceWith(completed);
		expect(second).toHaveBeenCalledExactlyOnceWith(completed);
	});

	it.each([
		[
			'throws',
			() => {
				throw new Error('The listener failed');
			},
		],
		['rejects', async () => await Promise.reject(new Error('The listener failed'))],
	])('logs a listener that %s and still calls the next listener', async (_name, failing) => {
		const next = vi.fn();
		listeners.add(failing);
		listeners.add(next);

		await listeners.notify(completed);

		expect(next).toHaveBeenCalledExactlyOnceWith(completed);
		expect(scopedLogger.error).toHaveBeenCalledExactlyOnceWith(
			'An engine v2 execution stopped listener failed',
			{
				executionId: 'exec-1',
				type: 'execution:completed',
				error: new Error('The listener failed'),
			},
		);
	});
});
