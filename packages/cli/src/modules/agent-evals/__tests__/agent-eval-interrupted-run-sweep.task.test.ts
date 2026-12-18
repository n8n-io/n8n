import type { InstanceRegistration } from '@n8n/api-types';
import { mockLogger } from '@n8n/backend-test-utils';
import { InstanceRegistryProxyService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { AgentEvalRunRepository } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AgentEvalInterruptedRunSweepTask } from '../agent-eval-interrupted-run-sweep.task';

function setup({
	instances = [] as Array<Partial<InstanceRegistration>>,
	registryFails = false,
	multiMain = true,
} = {}) {
	const registry = new InstanceRegistryProxyService();
	registry.registerProvider({
		getAllInstances: async () => {
			if (registryFails) throw new Error('Redis unavailable');
			return instances as InstanceRegistration[];
		},
		getLocalInstance: () => null,
	});
	const runRepository = mock<AgentEvalRunRepository>();
	runRepository.markIncompleteAsErrorExceptInstances.mockResolvedValue({
		affected: 1,
		raw: [],
		generatedMaps: [],
	});
	const task = new AgentEvalInterruptedRunSweepTask(
		mockLogger(),
		mock<GlobalConfig>({ multiMainSetup: { enabled: multiMain } }),
		mock<InstanceSettings>({ hostId: 'main-new' }),
		registry,
		runRepository,
	);
	return { task, runRepository };
}

describe('AgentEvalInterruptedRunSweepTask', () => {
	it('repeats on the cluster after the registration TTL, so a crashed main is swept once its registration expires', () => {
		const { task } = setup();

		expect(task.name).toBe('agent-eval-interrupted-run-sweep');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 120 });
		expect(task.target).toEqual({
			scope: 'cluster',
			scheduler: { retryOnFailure: true },
			leaderTimer: { runOnTakeover: true },
		});
	});

	it('ends the runs of mains that are no longer in the registry, and keeps the others', async () => {
		// `main-old` was this main before its restart. It is not in the registry.
		const { task, runRepository } = setup({
			instances: [
				{ instanceType: 'main', hostId: 'main-other' },
				{ instanceType: 'worker', hostId: 'worker-1' },
			],
		});

		await task.run();

		const [live] = runRepository.markIncompleteAsErrorExceptInstances.mock.calls[0];
		expect(new Set(live)).toEqual(new Set(['main-other', 'worker-1', 'main-new']));
	});

	it.each([
		['the registry cannot be read', { registryFails: true }],
		['the registry lists no main', { instances: [] }],
	])('ends no run when %s', async (_case, options) => {
		const { task, runRepository } = setup(options);

		await task.run();

		expect(runRepository.markIncompleteAsErrorExceptInstances).not.toHaveBeenCalled();
	});

	it('does nothing with a single main, where startup already sweeps every run', async () => {
		const { task, runRepository } = setup({
			multiMain: false,
			instances: [{ instanceType: 'main', hostId: 'main-new' }],
		});

		await task.run();

		expect(runRepository.markIncompleteAsErrorExceptInstances).not.toHaveBeenCalled();
	});
});
