import type { CodeSandboxConfig } from '@n8n/config';
import type { SystemTaskClass } from '@n8n/decorators';

import { RuntimeVolumeProvisioningTask } from './runtime-volume/runtime-volume-provisioning.task';

/**
 * The system tasks of the code sandbox backend. Without a volume publisher
 * key, n8n cannot publish the runtime volume, so the task that does is left out.
 */
export function codeSandboxSystemTasks(config: CodeSandboxConfig): SystemTaskClass[] {
	return config.volumePublisherApiKey === '' ? [] : [RuntimeVolumeProvisioningTask];
}
