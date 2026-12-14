import type { CodeSandboxConfig } from '@n8n/config';

import { codeSandboxSystemTasks } from '../code-sandbox-system-tasks';
import { RuntimeVolumeProvisioningTask } from '../runtime-volume/runtime-volume-provisioning.task';

describe('codeSandboxSystemTasks', () => {
	it('has the runtime volume task when a volume publisher key is set', () => {
		const config = { volumePublisherApiKey: 'publisher-key' } as CodeSandboxConfig;

		expect(codeSandboxSystemTasks(config)).toEqual([RuntimeVolumeProvisioningTask]);
	});

	it('has no task without a volume publisher key', () => {
		const config = { volumePublisherApiKey: '' } as CodeSandboxConfig;

		expect(codeSandboxSystemTasks(config)).toEqual([]);
	});
});
