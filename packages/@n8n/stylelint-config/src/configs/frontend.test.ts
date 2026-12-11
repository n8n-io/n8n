import { baseConfig } from './base';
import { frontendConfig } from './frontend';

describe('frontendConfig', () => {
	it('raises @n8n/css-var-naming to an error', () => {
		expect(frontendConfig.rules?.['@n8n/css-var-naming']).toEqual([true, { severity: 'error' }]);
	});

	it('keeps every other part of baseConfig', () => {
		const { '@n8n/css-var-naming': _, ...frontendRules } = frontendConfig.rules ?? {};
		const { '@n8n/css-var-naming': __, ...baseRules } = baseConfig.rules ?? {};

		expect(frontendRules).toEqual(baseRules);
		expect({ ...frontendConfig, rules: undefined }).toEqual({ ...baseConfig, rules: undefined });
	});
});
