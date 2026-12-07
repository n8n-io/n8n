import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

@BackendModule({ name: 'model-catalog' })
export class ModelCatalogModule implements ModuleInterface {
	async init() {
		const { ModelCatalogService } = await import('./model-catalog.service.js');
		Container.get(ModelCatalogService).start();
	}
}
