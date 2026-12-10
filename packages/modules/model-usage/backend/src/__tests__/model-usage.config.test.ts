import { Container } from '@n8n/di';

import { ModelUsageConfig } from '../model-usage.config';

beforeEach(() => {
	Container.reset();
	delete process.env.N8N_MODEL_USAGE_ENABLED;
});

afterAll(() => {
	delete process.env.N8N_MODEL_USAGE_ENABLED;
});

describe('ModelUsageConfig', () => {
	it('is off by default', () => {
		expect(Container.get(ModelUsageConfig).enabled).toBe(false);
	});

	it('turns on from the environment', () => {
		process.env.N8N_MODEL_USAGE_ENABLED = 'true';

		expect(Container.get(ModelUsageConfig).enabled).toBe(true);
	});
});
