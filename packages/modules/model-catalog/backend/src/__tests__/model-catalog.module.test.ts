import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelCatalogModule } from '../model-catalog.module';
import { ModelCatalogService } from '../model-catalog.service';

afterEach(() => {
	Container.reset();
});

describe('ModelCatalogModule', () => {
	it('registers the module entrypoint', () => {
		expect(Container.get(ModuleMetadata).get('model-catalog')?.class).toBe(ModelCatalogModule);
	});

	it('starts the service on init', async () => {
		const start = vi.fn();
		Container.set(ModelCatalogService, { start } as unknown as ModelCatalogService);

		await new ModelCatalogModule().init();

		expect(start).toHaveBeenCalledTimes(1);
	});
});
