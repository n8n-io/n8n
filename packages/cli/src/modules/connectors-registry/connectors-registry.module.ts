import { Logger } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * Generates declarative nodes and credential types from the integration
 * manifests of the n8n Connectors registries.
 */
@BackendModule({ name: 'connectors-registry' })
export class ConnectorsRegistryModule implements ModuleInterface {
	async init() {
		const { ConnectorsRegistryService } = await import('./connectors-registry.service.js');
		await Container.get(ConnectorsRegistryService).init();
	}

	async nodeLoaders() {
		const { ConnectorsRegistryNodeLoader } = await import('./connectors-registry-node-loader.js');
		return [new ConnectorsRegistryNodeLoader(Container.get(Logger))];
	}
}
