import { resolveSystemTask } from '@n8n/decorators';
import { mock } from 'vitest-mock-extended';

import type { RuntimeVolumeProvisioner } from '../runtime-volume-provisioner';
import { RuntimeVolumeProvisioningTask } from '../runtime-volume-provisioning.task';

describe('RuntimeVolumeProvisioningTask', () => {
	const provisioner = mock<RuntimeVolumeProvisioner>();
	const task = new RuntimeVolumeProvisioningTask(provisioner);

	it('runs one time for the cluster each minute, with 15 minutes for a run and no retry', () => {
		expect(task.target.scope).toBe('cluster');
		expect(resolveSystemTask(task)).toEqual({
			schedule: { kind: 'interval', intervalSeconds: 60 },
			runOptions: expect.objectContaining({ maxAttempts: 1, timeoutSeconds: 900 }),
		});
	});

	it('runs on the leader timer at takeover while the scheduler is off', () => {
		// oxlint-disable-next-line typescript/no-deprecated -- The leader timer still runs the task while the scheduler is off.
		expect(task.target.leaderTimer).toEqual({ runOnTakeover: true });
	});

	it('fails the occurrence when the provisioning fails', async () => {
		const failure = new Error('no volume store');
		provisioner.provisionJsRuntime.mockRejectedValueOnce(failure);

		await expect(task.run(new AbortController().signal)).rejects.toBe(failure);
	});

	describe('signal of a run', () => {
		let timeout: AbortController;
		let caller: AbortController;
		let runSignal: AbortSignal;

		beforeEach(async () => {
			timeout = new AbortController();
			caller = new AbortController();
			provisioner.provisionJsRuntime.mockClear();
			vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal);
			await task.run(caller.signal);
			[[runSignal]] = provisioner.provisionJsRuntime.mock.calls;
		});

		it('aborts after 15 minutes, also on the leader timer', () => {
			expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(900_000);
			expect(runSignal.aborted).toBe(false);

			timeout.abort();

			expect(runSignal.aborted).toBe(true);
		});

		it('aborts when the caller aborts', () => {
			expect(runSignal.aborted).toBe(false);

			caller.abort();

			expect(runSignal.aborted).toBe(true);
		});
	});
});
