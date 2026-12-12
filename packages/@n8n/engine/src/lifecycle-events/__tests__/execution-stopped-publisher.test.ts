import { describe, expect, it, vi } from 'vitest';

import {
	withExecutionStoppedCallback,
	type ExecutionStoppedEvent,
} from '../execution-stopped-publisher';
import type { LifecycleEvent } from '../lifecycle-event.types';

const at = '2026-01-01T00:00:00.000Z';
const executionFields = { executionId: 'exec-1', workflowId: 'wf-1', at };
const stepFields = {
	executionId: 'exec-1',
	stepId: 'step-1',
	nodeId: 'node-a',
	nodeName: 'A',
	iteration: 0,
	at,
};

const stoppedEvents: ExecutionStoppedEvent[] = [
	{ type: 'execution:waiting', ...executionFields, awaitsRequest: true },
	{ type: 'execution:completed', ...executionFields },
	{ type: 'execution:failed', ...executionFields },
	{ type: 'execution:cancelled', ...executionFields },
];

const otherEvents: LifecycleEvent[] = [
	{ type: 'execution:started', ...executionFields, mode: 'production', hostMode: 'trigger' },
	{ type: 'step:started', ...stepFields },
	{ type: 'step:completed', ...stepFields, outputs: [] },
	{ type: 'step:failed', ...stepFields, error: { name: 'Error', message: 'It failed' } },
	{ type: 'step:waiting', ...stepFields },
];

const fakes = () => ({
	next: { publish: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) },
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
});

describe('withExecutionStoppedCallback', () => {
	it.each(stoppedEvents)('tells the host about $type and passes it on', (event) => {
		const { next, logger } = fakes();
		const executionStopped = vi.fn();

		withExecutionStoppedCallback(next, executionStopped, logger).publish(event);

		expect(executionStopped).toHaveBeenCalledExactlyOnceWith(event);
		expect(next.publish).toHaveBeenCalledExactlyOnceWith(event);
	});

	it.each(otherEvents)('passes $type on and does not tell the host', (event) => {
		const { next, logger } = fakes();
		const executionStopped = vi.fn();

		withExecutionStoppedCallback(next, executionStopped, logger).publish(event);

		expect(executionStopped).not.toHaveBeenCalled();
		expect(next.publish).toHaveBeenCalledExactlyOnceWith(event);
	});

	it.each([
		[
			'throws',
			() => {
				throw new Error('The host failed');
			},
		],
		['rejects', async () => await Promise.reject(new Error('The host failed'))],
	])('logs a callback that %s and still passes the event on', async (_name, executionStopped) => {
		const { next, logger } = fakes();
		const [, completed] = stoppedEvents;

		withExecutionStoppedCallback(next, executionStopped, logger).publish(completed);

		expect(next.publish).toHaveBeenCalledExactlyOnceWith(completed);
		await vi.waitFor(() =>
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith('The execution stopped callback failed', {
				executionId: 'exec-1',
				type: 'execution:completed',
				error: new Error('The host failed'),
			}),
		);
	});

	it('stops the next publisher', async () => {
		const { next, logger } = fakes();

		await withExecutionStoppedCallback(next, vi.fn(), logger).stop();

		expect(next.stop).toHaveBeenCalledOnce();
	});

	it('returns the publisher itself when the host gives no callback', () => {
		const { next, logger } = fakes();

		expect(withExecutionStoppedCallback(next, undefined, logger)).toBe(next);
	});
});
