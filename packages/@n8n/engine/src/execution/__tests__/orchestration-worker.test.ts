import { describe, expect, it, vi } from 'vitest';

import type { OrchestrationMessage } from '../../queue';
import { fakeWorkQueueConsumer } from '../../queue/__tests__/fake-work-queue';
import type { ExecutionStartHandler } from '../execution-start-handler';
import { OrchestrationWorker } from '../orchestration-worker';
import type { RoundRecordedHandler } from '../round-recorded-handler';
import type { StepSettledHandler } from '../step-settled-handler';

function setup() {
	const consumer = fakeWorkQueueConsumer<OrchestrationMessage>();
	const startHandler = { handle: vi.fn() };
	const settledHandler = { handle: vi.fn() };
	const roundHandler = { handle: vi.fn() };
	const worker = new OrchestrationWorker(
		consumer,
		startHandler as unknown as ExecutionStartHandler,
		settledHandler as unknown as StepSettledHandler,
		roundHandler as unknown as RoundRecordedHandler,
	);
	worker.start();
	const [[dispatch]] = consumer.start.mock.calls;
	return { dispatch, startHandler, settledHandler, roundHandler };
}

describe('OrchestrationWorker', () => {
	it.each<[OrchestrationMessage, 'startHandler' | 'settledHandler' | 'roundHandler']>([
		[{ type: 'execution:enqueued', executionId: 'exec-1' }, 'startHandler'],
		[{ type: 'step:settled', executionId: 'exec-1', stepId: 'step-1' }, 'settledHandler'],
		[{ type: 'round:recorded', executionId: 'exec-1', stepId: 'step-1' }, 'roundHandler'],
	])('routes a $type message to its handler only', async (message, target) => {
		const handlers = setup();

		await handlers.dispatch(message);

		for (const name of ['startHandler', 'settledHandler', 'roundHandler'] as const) {
			if (name === target) {
				expect(handlers[name].handle).toHaveBeenCalledExactlyOnceWith(message);
			} else {
				expect(handlers[name].handle).not.toHaveBeenCalled();
			}
		}
	});
});
