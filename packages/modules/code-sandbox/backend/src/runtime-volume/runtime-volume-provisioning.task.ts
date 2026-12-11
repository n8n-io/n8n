import { Time } from '@n8n/constants';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { RuntimeVolumeProvisioner } from './runtime-volume-provisioner';

// An n8n upgrade keeps the clock of the stored job, so the interval is the
// longest time that code tasks of a new n8n version fail for a missing volume.
const PROVISIONING_INTERVAL_SECONDS = 1 * Time.minutes.toSeconds;

const PROVISIONING_TIMEOUT_SECONDS = 15 * Time.minutes.toSeconds;

/**
 * Returns a signal that also aborts at the provisioning timeout. The leader
 * timer sets no timeout, and a run that does not end stops the next occurrences.
 */
function withProvisioningTimeout(signal: AbortSignal): AbortSignal {
	return AbortSignal.any([
		signal,
		AbortSignal.timeout(PROVISIONING_TIMEOUT_SECONDS * Time.seconds.toMilliseconds),
	]);
}

/**
 * Keeps the volume of the code runtime of this n8n version on the sandbox
 * service, so code sandboxes can start.
 */
@SystemTask()
export class RuntimeVolumeProvisioningTask implements SystemTask {
	readonly name = 'code-runtime-volume-provisioning';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(PROVISIONING_INTERVAL_SECONDS);

	readonly target = clusterTarget({
		// The next occurrence is the retry.
		scheduler: { retryOnFailure: false, timeoutSeconds: PROVISIONING_TIMEOUT_SECONDS },
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: { runOnTakeover: true },
	});

	constructor(private readonly provisioner: RuntimeVolumeProvisioner) {}

	async run(signal: AbortSignal): Promise<void> {
		await this.provisioner.provisionJsRuntime(withProvisioningTimeout(signal));
	}
}
