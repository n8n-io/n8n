import { Container } from '@n8n/di';

import { ModelCatalogConfig } from '../model-catalog.config';

const ENV_NAMES = ['N8N_MODEL_CATALOG_ENABLED', 'N8N_MODEL_CATALOG_URL', 'N8N_DISABLED_MODULES'];

beforeEach(() => {
	Container.reset();
	for (const name of ENV_NAMES) delete process.env[name];
});

afterAll(() => {
	for (const name of ENV_NAMES) delete process.env[name];
});

describe('ModelCatalogConfig', () => {
	it('is on and uses the n8n catalog host by default', () => {
		const config = Container.get(ModelCatalogConfig);

		expect(config.enabled).toBe(true);
		expect(config.url).toBe('https://model-catalog.n8n.io');
	});

	it('reads both settings from the environment', () => {
		process.env.N8N_MODEL_CATALOG_ENABLED = 'false';
		process.env.N8N_MODEL_CATALOG_URL = 'https://mirror.example.com/catalog';

		const config = Container.get(ModelCatalogConfig);

		expect(config.enabled).toBe(false);
		expect(config.url).toBe('https://mirror.example.com/catalog');
	});

	it('is off when the module is disabled', () => {
		process.env.N8N_DISABLED_MODULES = 'insights,model-catalog';

		expect(Container.get(ModelCatalogConfig).enabled).toBe(false);
	});
});
