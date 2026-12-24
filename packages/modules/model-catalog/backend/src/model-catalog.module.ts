import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

// Only main fetches at startup, where the UI and agents need data at once. On other
// processes the service fetches on the first read, so a process that never reads downloads nothing.
@BackendModule({ name: 'model-catalog', instanceTypes: ['main'] })
export class ModelCatalogModule implements ModuleInterface {
	async init() {
		const { ModelCatalogService } = await import('./model-catalog.service.js');
		Container.get(ModelCatalogService).start();
	}
}
