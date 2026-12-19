import type { N8NStack } from 'n8n-containers/stack';
import { createN8NStack } from 'n8n-containers/stack';

import { HarnessStack, stopAllStacks } from './stack';

vi.mock('n8n-containers/stack', () => ({
	createN8NStack: vi.fn().mockRejectedValue(new Error('createN8NStack called')),
}));

describe('HarnessStack.start', () => {
	test('rejects external runners with more than one worker', async () => {
		await expect(
			HarnessStack.start({ name: 'runners', workers: 2, runners: 'external', scale: 1 }),
		).rejects.toThrow('external runners serve only worker 1');
	});
});

describe('stopAllStacks', () => {
	test('reports a stack that fails to stop once and then forgets it', async () => {
		const stack = {
			baseUrl: 'http://localhost:5678',
			findContainers: () => [],
			stop: async () => {
				throw new Error('container still running');
			},
		} as unknown as N8NStack;
		vi.mocked(createN8NStack).mockResolvedValueOnce(stack);
		await HarnessStack.start({ name: 'stop', workers: 1, runners: 'internal', scale: 1 });

		await expect(stopAllStacks()).rejects.toThrow('failed to stop every stack');
		await expect(stopAllStacks()).resolves.toBeUndefined();
	});
});
