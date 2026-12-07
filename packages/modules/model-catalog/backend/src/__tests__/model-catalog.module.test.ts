import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelCatalogModule } from '../model-catalog.module';

describe('ModelCatalogModule', () => {
	it('registers the module entrypoint', () => {
		expect(Container.get(ModuleMetadata).get('model-catalog')?.class).toBe(ModelCatalogModule);
	});
});
