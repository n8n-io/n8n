import { Logger } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';

import type { DurableLeaseService } from './durable-lease.service';

@BackendModule({ name: 'durable-leases', instanceTypes: ['main'] })
export class DurableLeasesModule implements ModuleInterface {
	private service: DurableLeaseService | undefined;

	async init(): Promise<void> {
		const { DurableLeaseService } = await import('./durable-lease.service.js');
		// Builds the service at startup, so invalid lease timings stop n8n before any kind registers.
		this.service = Container.get(DurableLeaseService);

		const testKeys = process.env.N8N_LEASES_TEST_KIND_KEYS;
		if (testKeys) {
			const { testLeaseKind } = await import('./test-lease-kind.js');
			const logger = Container.get(Logger).scoped('durable-leases');
			void this.service
				.registerKind(testLeaseKind(testKeys.split(','), logger))
				.catch((error: unknown) => logger.error('Test lease kind failed to register', { error }));
		}
	}

	// Runs on every instance that loads the module, so it stops only a service that init built.
	@OnShutdown()
	async shutdown(): Promise<void> {
		await this.service?.stop();
	}
}
