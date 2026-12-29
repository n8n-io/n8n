import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelCatalogModule } from '../model-catalog.module';
import { ModelCatalogService } from '../model-catalog.service';

// The decorator registers the module once, at import. Read it before a reset clears it.
const entry = Container.get(ModuleMetadata).get('model-catalog');

afterEach(() => {
	Container.reset();
});

describe('ModelCatalogModule', () => {
	it('registers the module entrypoint', () => {
		expect(entry?.class).toBe(ModelCatalogModule);
	});

	it('runs on main only', () => {
		expect(entry?.instanceTypes).toEqual(['main']);
	});

	it('starts the service on init', async () => {
		const start = vi.fn();
		Container.set(ModelCatalogService, { start } as unknown as ModelCatalogService);

		await new ModelCatalogModule().init();

		expect(start).toHaveBeenCalledTimes(1);
	});
});
