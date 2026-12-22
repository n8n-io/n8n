import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { CustomFieldsModule } from '../custom-fields.module';

describe('CustomFieldsModule', () => {
	const originalValue = process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

	afterEach(() => {
		if (originalValue === undefined) delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
		else process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = originalValue;
	});

	it('registers the module entrypoint for main instances only', () => {
		const entry = Container.get(ModuleMetadata).get('custom-fields');

		expect(entry?.class).toBe(CustomFieldsModule);
		expect(entry?.instanceTypes).toEqual(['main']);
	});

	describe('settings()', () => {
		it('reports the feature as off when the variable is not set', async () => {
			delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

			expect(await new CustomFieldsModule().settings()).toEqual({ enabled: false });
		});

		it('reports the feature as on when the variable is true', async () => {
			process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

			expect(await new CustomFieldsModule().settings()).toEqual({ enabled: true });
		});

		it.each(['false', '1', 'TRUE', ''])(
			'reports the feature as off when the variable is %j',
			async (value) => {
				process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = value;

				expect(await new CustomFieldsModule().settings()).toEqual({ enabled: false });
			},
		);
	});
});
