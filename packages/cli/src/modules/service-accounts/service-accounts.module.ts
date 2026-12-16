import { Logger, ModuleRegistry, type ModuleName } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * The management API of the service accounts that admins create. The accounts
 * of agents have their own switch and are not managed here.
 */
@BackendModule({ name: 'service-accounts', instanceTypes: ['main'] })
export class ServiceAccountsModule implements ModuleInterface {
	async init() {
		const { isServiceAccountsFeatureEnabled } = await import('@/services/service-accounts-flag.js');
		// With the flag off, the routes are not registered: the API does not exist for any caller.
		if (!isServiceAccountsFeatureEnabled()) return;

		// Each account gets a client at the OAuth server of n8n.
		const registry = Container.get(ModuleRegistry);
		const required: ModuleName[] = ['oauth-server'];
		const missing = required.filter((name) => !registry.isActive(name));
		if (missing.length > 0) {
			Container.get(Logger).warn(
				'The service accounts API is off, because modules that it needs are not active',
				{ missing },
			);
			return;
		}

		await import('./service-accounts.controller.js');

		const { ServiceAccountTelemetryEventRelay } = await import(
			'./service-account-telemetry.event-relay.js'
		);
		Container.get(ServiceAccountTelemetryEventRelay).init();
	}
}
