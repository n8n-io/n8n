import type { N8NStack } from 'n8n-containers/stack';
import { createN8NStack } from 'n8n-containers/stack';

import { HarnessStack, stopAllStacks } from './stack';

vi.mock('n8n-containers/stack', () => ({
	createN8NStack: vi.fn().mockRejectedValue(new Error('createN8NStack called')),
}));

const HOOK = { point: 'claim', file: 'a.js', target: '', method: 'run' };

const stackWithoutContainers = (stop: () => Promise<void>) =>
	({
		baseUrl: 'http://localhost:5678',
		findContainers: () => [],
		stop,
	}) as unknown as N8NStack;

describe('HarnessStack.start', () => {
	test('rejects external runners with more than one worker', async () => {
		await expect(
			HarnessStack.start({ name: 'runners', workers: 2, runners: 'external', scale: 1 }),
		).rejects.toThrow('external runners serve only worker 1');
	});

	test('passes the scaled timeouts to the containers', async () => {
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWithoutContainers(async () => {}));

		await HarnessStack.start({ name: 'scale', workers: 1, runners: 'internal', scale: 6 });
		await stopAllStacks();

		expect(createN8NStack).toHaveBeenLastCalledWith(
			expect.objectContaining({
				env: expect.objectContaining({ QUEUE_WORKER_LOCK_DURATION: '10000' }),
			}),
		);
	});

	test('stops the stack when a hook did not install', async () => {
		const stop = vi.fn(async () => {});
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWithoutContainers(stop));

		await expect(
			HarnessStack.start({
				name: 'hooks',
				workers: 1,
				runners: 'internal',
				scale: 1,
				hooks: [HOOK],
			}),
		).rejects.toThrow('hook claim has no container');
		expect(stop).toHaveBeenCalledTimes(1);
	});

	test('reports the hook and the stop failure when both fail', async () => {
		const stop = async () => {
			throw new Error('container still running');
		};
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWithoutContainers(stop));

		await expect(
			HarnessStack.start({
				name: 'both',
				workers: 1,
				runners: 'internal',
				scale: 1,
				hooks: [HOOK],
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('hook claim has no container'),
			errors: [expect.any(Error), new Error('container still running')],
		});
	});
});

describe('stopAllStacks', () => {
	test('reports a stack that fails to stop once and then forgets it', async () => {
		const stack = stackWithoutContainers(async () => {
			throw new Error('container still running');
		});
		vi.mocked(createN8NStack).mockResolvedValueOnce(stack);
		await HarnessStack.start({ name: 'stop', workers: 1, runners: 'internal', scale: 1 });

		await expect(stopAllStacks()).rejects.toThrow('failed to stop every stack');
		await expect(stopAllStacks()).resolves.toBeUndefined();
	});
});
