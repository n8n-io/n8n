import type { InstanceRegistration } from '@n8n/api-types';
import { mockLogger } from '@n8n/backend-test-utils';
import { InstanceRegistryProxyService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { AgentEvalRunRepository } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AgentEvalInterruptedRunSweep } from '../agent-eval-interrupted-run-sweep.service';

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
	runRepository.markRunningAsErrorExceptInstances.mockResolvedValue({
		affected: 1,
		raw: [],
		generatedMaps: [],
	});
	const sweep = new AgentEvalInterruptedRunSweep(
		mockLogger(),
		mock<GlobalConfig>({ multiMainSetup: { enabled: multiMain } }),
		mock<InstanceSettings>({ hostId: 'main-new' }),
		registry,
		runRepository,
	);
	return { sweep, runRepository };
}

describe('AgentEvalInterruptedRunSweep', () => {
	afterEach(() => vi.useRealTimers());

	it('ends the runs of mains that are no longer in the registry, and keeps the others', async () => {
		// `main-old` was this main before its restart. It is not in the registry.
		const { sweep, runRepository } = setup({
			instances: [
				{ instanceType: 'main', hostId: 'main-other' },
				{ instanceType: 'worker', hostId: 'worker-1' },
			],
		});

		await sweep.sweep();

		const [live] = runRepository.markRunningAsErrorExceptInstances.mock.calls[0];
		expect(new Set(live)).toEqual(new Set(['main-other', 'worker-1', 'main-new']));
	});

	it.each([
		['the registry cannot be read', { registryFails: true }],
		['the registry lists no main', { instances: [] }],
	])('ends no run when %s', async (_case, options) => {
		const { sweep, runRepository } = setup(options);

		await sweep.sweep();

		expect(runRepository.markRunningAsErrorExceptInstances).not.toHaveBeenCalled();
	});

	it('repeats on the leader of a multi-main setup, so a crashed main is swept once its registration expires', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const { sweep, runRepository } = setup({
			instances: [{ instanceType: 'main', hostId: 'main-new' }],
		});

		sweep.start();
		await vi.waitFor(() =>
			expect(runRepository.markRunningAsErrorExceptInstances).toHaveBeenCalledOnce(),
		);
		await vi.advanceTimersByTimeAsync(AgentEvalInterruptedRunSweep.INTERVAL_MS);
		expect(runRepository.markRunningAsErrorExceptInstances).toHaveBeenCalledTimes(2);

		sweep.stop();
		await vi.advanceTimersByTimeAsync(AgentEvalInterruptedRunSweep.INTERVAL_MS);
		expect(runRepository.markRunningAsErrorExceptInstances).toHaveBeenCalledTimes(2);
	});

	it('does nothing with a single main, where startup already sweeps every run', async () => {
		const { sweep, runRepository } = setup({ multiMain: false });

		sweep.start();
		await Promise.resolve();

		expect(runRepository.markRunningAsErrorExceptInstances).not.toHaveBeenCalled();
	});
});
