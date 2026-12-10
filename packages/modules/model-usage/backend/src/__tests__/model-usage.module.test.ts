import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelUsageModule } from '../model-usage.module';

describe('ModelUsageModule', () => {
	it('registers the module entrypoint', () => {
		expect(Container.get(ModuleMetadata).get('model-usage')?.class).toBe(ModelUsageModule);
	});
});
